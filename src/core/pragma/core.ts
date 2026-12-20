/**
 * Family-agnostic pragma extraction, YAML parsing, duplicate-key detection,
 * and non-crossing pragma/marker pool reconciliation. Pure (zero I/O).
 */

import type { PragmaSlug } from "../../contracts/errors";

export type AstGrepMatch = {
  ruleId: string;
  file: string;
  text?: string;
  range?: {
    start?: { line?: number; column?: number };
    end?: { line?: number; column?: number };
  };
  metaVariables?: {
    single?: Record<string, { text?: string }>;
  };
};

export type PragmaDiagnostic<TSlug extends PragmaSlug> = {
  reason: string;
  slug: TSlug;
};

export type PragmaError<TSlug extends PragmaSlug = PragmaSlug> = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  message: string;
  slug: TSlug;
};

export type Located = { file: string; marker_line: number };

export type PragmaBlockSpec<TSlug extends PragmaSlug> = {
  markers: readonly string[];
  diagnostics: {
    noMarker: PragmaDiagnostic<TSlug>;
    duplicateMarker: PragmaDiagnostic<TSlug>;
    noBlock: PragmaDiagnostic<TSlug>;
  };
};

export type PragmaFamily<TSlug extends PragmaSlug, TParsed> = {
  markers: readonly string[];
  pragmaRuleIds: ReadonlySet<string>;
  markerRuleIds: ReadonlySet<string>;
  keys: readonly string[];
  validate(parsed: Record<string, unknown>): TParsed | PragmaDiagnostic<TSlug>;
  diagnostics: {
    noMarker: PragmaDiagnostic<TSlug>;
    duplicateMarker: PragmaDiagnostic<TSlug>;
    noBlock: PragmaDiagnostic<TSlug>;
    invalidYaml: (detail: string) => PragmaDiagnostic<TSlug>;
    notMapping: (kind: string) => PragmaDiagnostic<TSlug>;
    duplicateKey: (key: string) => PragmaDiagnostic<TSlug>;
    unliftedMarker: (text: string) => PragmaDiagnostic<TSlug>;
  };
};

export const LINE_COMMENT_RE = /^[ \t]*\/\//;
const PY_LITERAL_RE = /^[ \t]*[rbufRBUF]{0,2}("""|'''|"|')([\s\S]*)\1[ \t]*$/;
const BLANK_RE = /^\s*$/;
const TOP_KEY_RE = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:(\s|$)/;

export function stripCommentSyntax(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  if (/^[ \t]*\/\*\*/.test(normalized)) {
    const inner = normalized.replace(/^[ \t]*\/\*\*/, "").replace(/\*\/[ \t]*$/, "");
    return inner
      .split("\n")
      .map((l) => l.replace(/^[ \t]*\*[ \t]?/, ""))
      .join("\n");
  }
  if (/^[ \t]*\/\*/.test(normalized)) {
    const inner = normalized.replace(/^[ \t]*\/\*/, "").replace(/\*\/[ \t]*$/, "");
    return inner
      .split("\n")
      .map((l) => l.replace(/^[ \t]*\*?[ \t]?/, ""))
      .join("\n");
  }
  if (/^[ \t]*\/\//.test(normalized)) {
    return normalized
      .split("\n")
      .map((l) => l.replace(/^[ \t]*\/\/[ \t]?/, ""))
      .join("\n");
  }
  if (/^[ \t]*#/.test(normalized)) {
    return normalized
      .split("\n")
      .map((l) => l.replace(/^[ \t]*#[ \t]?/, ""))
      .join("\n");
  }
  const m = PY_LITERAL_RE.exec(normalized);
  return m ? m[2]! : normalized;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MARKER_RES = new Map<string, RegExp>();
function markersRe(markers: readonly string[], tail = "\\s*$"): RegExp {
  const key = `${tail}\x00${markers.join("\x00")}`;
  let re = MARKER_RES.get(key);
  if (!re) {
    re = new RegExp(`^\\s*(?:${markers.map(escapeRe).join("|")})${tail}`);
    MARKER_RES.set(key, re);
  }
  return re;
}

export function markerIndexIn(lines: readonly string[], markers: readonly string[]): number | null {
  const i = lines.findIndex((l) => markersRe(markers).test(l));
  return i < 0 ? null : i;
}

function markerLeadIndexIn(lines: readonly string[], markers: readonly string[]): number | null {
  const i = lines.findIndex((l) => markersRe(markers, "(?![\\w:-])").test(l));
  return i < 0 ? null : i;
}

export type PragmaBlockOk = { block: string; markerIndex: number };
export type PragmaBlockErr<TSlug extends PragmaSlug> = {
  markerIndex: number | null;
  reason: string;
  slug: TSlug;
};

export function extractPragmaBlock<TSlug extends PragmaSlug>(
  stripped: string,
  family: PragmaBlockSpec<TSlug>,
): PragmaBlockOk | PragmaBlockErr<TSlug> {
  const re = markersRe(family.markers);
  const lines = stripped.split("\n");
  const found: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i]!)) found.push(i);
  }
  if (found.length === 0) return { markerIndex: null, ...family.diagnostics.noMarker };
  if (found.length > 1) return { markerIndex: found[0]!, ...family.diagnostics.duplicateMarker };

  const markerIndex = found[0]!;
  const markerIndent = indentOf(lines[markerIndex]!);
  const body: string[] = [];
  for (let i = markerIndex + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (BLANK_RE.test(line)) {
      body.push("");
      continue;
    }
    if (indentOf(line) <= markerIndent) break;
    body.push(line);
  }
  while (body.length > 0 && body[body.length - 1] === "") body.pop();
  if (body.length === 0) return { markerIndex, ...family.diagnostics.noBlock };

  const minIndent = Math.min(...body.filter((l) => l !== "").map(indentOf));
  const block = body.map((l) => (l === "" ? "" : l.slice(minIndent))).join("\n");
  return { block, markerIndex };
}

export function findDuplicateKey(block: string): string | null {
  const seen = new Set<string>();
  for (const line of block.split("\n")) {
    const key = TOP_KEY_RE.exec(line)?.[1];
    if (key === undefined) continue;
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

export const yamlKindOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v;

export function unknownKeys(parsed: Record<string, unknown>, allowed: readonly string[]): string[] {
  const allow = new Set<string>(allowed);
  return Object.keys(parsed)
    .filter((k) => !allow.has(k))
    .sort();
}

export const byPosition = <
  T extends { file: string; line: number; marker_line: number; symbol: string },
>(
  a: T,
  b: T,
): number => {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.marker_line !== b.marker_line) return a.marker_line - b.marker_line;
  return a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0;
};

export const positionKey = (file: string, markerLine: number): string => `${file}\x00${markerLine}`;

const RULE_INDEX = new WeakMap<readonly AstGrepMatch[], { length: number; byRule: Map<string, number[]> }>();

function ruleIndex(matches: readonly AstGrepMatch[]): Map<string, number[]> {
  const hit = RULE_INDEX.get(matches);
  if (hit && hit.length === matches.length) return hit.byRule;
  const byRule = new Map<string, number[]>();
  matches.forEach((m, i) => {
    const at = byRule.get(m.ruleId);
    if (at) at.push(i);
    else byRule.set(m.ruleId, [i]);
  });
  RULE_INDEX.set(matches, { length: matches.length, byRule });
  return byRule;
}

export function filterByRuleIds(matches: readonly AstGrepMatch[], ids: ReadonlySet<string>): AstGrepMatch[] {
  const byRule = ruleIndex(matches);
  const hits: number[] = [];
  for (const id of ids) {
    const at = byRule.get(id);
    if (at) for (const i of at) hits.push(i);
  }
  if (ids.size > 1) hits.sort((a, b) => a - b);
  return hits.map((i) => matches[i]!);
}

export type PragmaRead<TSlug extends PragmaSlug, TParsed> =
  | { markerIndex: number; value: TParsed }
  | { markerIndex: number | null; reason: string; slug: TSlug };

export function readPragmaBlock<TSlug extends PragmaSlug, TParsed>(
  text: string,
  family: PragmaFamily<TSlug, TParsed>,
): PragmaRead<TSlug, TParsed> {
  const block = extractPragmaBlock(stripCommentSyntax(text), family);
  if ("reason" in block) return block;

  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(block.block);
  } catch (err) {
    return { markerIndex: block.markerIndex, ...family.diagnostics.invalidYaml((err as Error).message) };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { markerIndex: block.markerIndex, ...family.diagnostics.notMapping(yamlKindOf(parsed)) };
  }
  const dupe = findDuplicateKey(block.block);
  if (dupe !== null) {
    return { markerIndex: block.markerIndex, ...family.diagnostics.duplicateKey(dupe) };
  }
  const validated = family.validate(parsed as Record<string, unknown>);
  if (validated !== null && typeof validated === "object" && "reason" in validated) {
    return { markerIndex: block.markerIndex, ...(validated as PragmaDiagnostic<TSlug>) };
  }
  return { markerIndex: block.markerIndex, value: validated as TParsed };
}

export type PragmaPass<TSlug extends PragmaSlug, TParsed> = {
  readonly family: PragmaFamily<TSlug, TParsed>;
  readonly pragmas: AstGrepMatch[];
  read(text: string): PragmaRead<TSlug, TParsed>;
  reconcile(outcomes: Iterable<Located>): PragmaError<TSlug>[];
};

export function openPragmaPass<TSlug extends PragmaSlug, TParsed>(
  family: PragmaFamily<TSlug, TParsed>,
  matches: readonly AstGrepMatch[],
): PragmaPass<TSlug, TParsed> {
  return {
    family,
    pragmas: filterByRuleIds(matches, family.pragmaRuleIds),
    read: (text) => readPragmaBlock(text, family),
    reconcile(outcomes) {
      const accounted = new Set<string>();
      for (const o of outcomes) accounted.add(positionKey(o.file, o.marker_line));
      const found: PragmaError<TSlug>[] = [];
      for (const m of filterByRuleIds(matches, family.markerRuleIds)) {
        const file = m.file;
        const matchLine = (m.range?.start?.line ?? 0) + 1;
        const text = m.text ?? "";
        const markerIndex = markerLeadIndexIn(stripCommentSyntax(text).split("\n"), family.markers);
        if (markerIndex === null) continue;
        const markerLine = matchLine + markerIndex;
        const key = positionKey(file, markerLine);
        if (accounted.has(key)) continue;
        accounted.add(key);
        const diagnosis = family.diagnostics.unliftedMarker(text);
        found.push({
          file,
          line: matchLine,
          marker_line: markerLine,
          symbol: "",
          message: `line ${markerLine}: ${diagnosis.reason}`,
          slug: diagnosis.slug,
        });
      }
      return found;
    },
  };
}
