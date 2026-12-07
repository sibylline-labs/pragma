/**
 * Python `#` comment-run reassembly and env key-site binding extractor.
 * Pure: file reads go through the caller's injected `SourceReader`.
 */

import { byPosition, filterByRuleIds, markerIndexIn, stripCommentSyntax, type AstGrepMatch } from "./core";

export type SourceReader = (file: string) => string | null;

export const KEY_MARKERS = ["@pragma:key", "pragma:key", "eris:key", "@eris:key"] as const;
export const KEY_SITE_RULE_IDS = new Set(["python-key-site", "ts-key-site", "tsx-key-site"]);

const PLAIN_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const QUOTED_LITERAL_RE = /^(["'])([\s\S]*)\1$/;
const COMMENT_LINE_RE = /^[ \t]*#/;
const ENV_MEMBER_RE = /^[A-Z][A-Z0-9_]*$/;
const SCALAR_ARM_RE =
  /^(string|number|boolean|undefined|null|true|false|-?\d+(\.\d+)?|"[^"\\]*"|'[^'\\]*'|`(?:[^`\\]|\\.)*`|SecretsStoreSecret)$/;
const ABSENT_ARM_RE = /^(undefined|null)$/;

/** Unwrap a plain quoted string literal (rejecting f-strings / computed expressions). */
export function parseAliasLiteral(raw: string): string | null {
  const m = QUOTED_LITERAL_RE.exec(raw.trim());
  if (!m) return null;
  const inner = m[2]!;
  return PLAIN_NAME_RE.test(inner) ? inner : null;
}

/** Unwrap a TS property name (bare identifier or plain quoted string). */
export function parseTsMemberName(raw: string): string | null {
  const trimmed = raw.trim();
  const quoted = QUOTED_LITERAL_RE.exec(trimmed);
  const inner = quoted ? quoted[2]! : trimmed;
  return PLAIN_NAME_RE.test(inner) ? inner : null;
}

type StringState = { triple: string | null; single: string | null };

function stringStateAfter(line: string, from: StringState): StringState {
  let { triple, single } = from;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (triple !== null) {
      if (c === "\\") i++;
      else if (line.startsWith(triple, i)) {
        triple = null;
        i += 2;
      }
    } else if (single !== null) {
      if (c === "\\") {
        if (i === line.length - 1) return { triple, single };
        i++;
      } else if (c === single) single = null;
    } else if (c === "#") break;
    else if (c === '"' || c === "'") {
      if (line.startsWith(c.repeat(3), i)) {
        triple = c.repeat(3);
        i += 2;
      } else single = c;
    }
  }
  return { triple, single: null };
}

export function pythonCommentLines(source: string): Map<number, string> {
  const out = new Map<number, string>();
  let state: StringState = { triple: null, single: null };
  let start = 0;
  let lineNo = 0;
  while (start <= source.length) {
    lineNo++;
    const nl = source.indexOf("\n", start);
    const raw = nl === -1 ? source.slice(start) : source.slice(start, nl);
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (state.triple === null && state.single === null && COMMENT_LINE_RE.test(line)) {
      out.set(lineNo, line.slice(line.indexOf("#")));
    } else {
      state = stringStateAfter(line, state);
    }
    if (nl === -1) break;
    start = nl + 1;
  }
  return out;
}

export type CommentIndex = (file: string) => Map<number, string> | undefined;

export function createCommentIndex(source: SourceReader | undefined): CommentIndex {
  const byFile = new Map<string, Map<number, string> | undefined>();
  return (file) => {
    if (byFile.has(file)) return byFile.get(file);
    const text = source?.(file) ?? null;
    const lines = text === null ? undefined : pythonCommentLines(text);
    byFile.set(file, lines);
    return lines;
  };
}

export function indexDeclEnds(pragmas: readonly AstGrepMatch[]): Map<string, number[]> {
  const byFile = new Map<string, number[]>();
  for (const m of pragmas) {
    const end = (m.range?.end?.line ?? m.range?.start?.line ?? 0) + 1;
    const ends = byFile.get(m.file);
    if (ends) ends.push(end);
    else byFile.set(m.file, [end]);
  }
  return byFile;
}

const isKeyMarkerLine = (text: string): boolean =>
  markerIndexIn(stripCommentSyntax(text).split("\n"), KEY_MARKERS) !== null;

export function pythonPragmaText(
  file: string,
  declLine: number,
  comments: CommentIndex,
  declEnds: ReadonlyMap<string, readonly number[]>,
): { text: string; startLine: number } | null {
  const lines = comments(file);
  if (!lines || lines.size === 0) return null;

  let floor = 0;
  for (const end of declEnds.get(file) ?? []) {
    if (end < declLine && end > floor) floor = end;
  }

  const collected: number[] = [];
  let headed = false;
  for (let i = declLine - 1; i > floor; i--) {
    const text = lines.get(i);
    if (text !== undefined) {
      collected.push(i);
      if (!headed && isKeyMarkerLine(text)) headed = true;
      continue;
    }
    if (headed) break;
  }
  if (collected.length === 0) return null;

  const startLine = collected[collected.length - 1]!;
  const endLine = collected[0]!;
  const out: string[] = [];
  for (let i = startLine; i <= endLine; i++) out.push(lines.get(i) ?? "");
  return { text: out.join("\n"), startLine };
}

function splitUnionArms(body: string): string[] {
  const arms: string[] = [];
  let arm = "";
  let inTemplate = false;
  let braceDepth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inTemplate) {
      arm += ch;
      if (ch === "\\" && i + 1 < body.length) arm += body[++i]!;
      else if (ch === "`" && braceDepth === 0) inTemplate = false;
      else if (ch === "$" && body[i + 1] === "{") {
        arm += "{";
        i++;
        braceDepth++;
      } else if (ch === "}" && braceDepth > 0) braceDepth--;
      continue;
    }
    if (ch === "`") {
      inTemplate = true;
      arm += ch;
    } else if (ch === "|" && braceDepth === 0) {
      arms.push(arm.trim());
      arm = "";
    } else {
      if (ch === "{" || ch === "(") braceDepth++;
      else if ((ch === "}" || ch === ")") && braceDepth > 0) braceDepth--;
      arm += ch;
    }
  }
  if (arm.trim() !== "") arms.push(arm.trim());
  return arms;
}

/** True when a TS type annotation represents a scalar env value (including branded scalar intersections). */
export function isScalarEnvAnnotation(raw: string): boolean {
  const body = raw.replace(/^:\s*/, "").trim();
  if (body === "") return false;
  const arms = splitUnionArms(body);
  if (arms.length === 0) return false;
  let hasValueArm = false;
  for (const arm of arms) {
    const unwrapped = arm.replace(/^\((.+)\)$/, "$1").trim();
    const head = unwrapped.split(/\s*&\s*/)[0]!.trim();
    if (!SCALAR_ARM_RE.test(unwrapped) && !/^(string|number|boolean)$/.test(head)) {
      return false;
    }
    if (!ABSENT_ARM_RE.test(unwrapped)) hasValueArm = true;
  }
  return hasValueArm;
}

export type KeySite = {
  file: string;
  line: number;
  end_line: number;
  key: string;
  symbol: string;
};

export function liftKeySites(matches: readonly AstGrepMatch[]): KeySite[] {
  const sites: KeySite[] = [];
  for (const m of filterByRuleIds(matches, KEY_SITE_RULE_IDS)) {
    const single = m.metaVariables?.single ?? {};
    const line = (m.range?.start?.line ?? 0) + 1;
    const endLine = (m.range?.end?.line ?? m.range?.start?.line ?? 0) + 1;
    if (m.ruleId === "python-key-site") {
      const key = parseAliasLiteral(single.ALIAS?.text ?? "");
      if (!key) continue;
      const cls = single.CLASS?.text ?? "";
      const field = single.FIELD?.text ?? "";
      sites.push({ file: m.file, line, end_line: endLine, key, symbol: cls ? `${cls}.${field}` : field });
      continue;
    }
    const key = parseTsMemberName(single.KEY?.text ?? "");
    const ann = single.ANN?.text ?? "";
    if (!key || !ENV_MEMBER_RE.test(key) || !isScalarEnvAnnotation(ann)) continue;
    const typeName = single.TYPE?.text ?? "";
    sites.push({ file: m.file, line, end_line: endLine, key, symbol: typeName ? `${typeName}.${key}` : key });
  }
  sites.sort((a, b) =>
    byPosition(
      { file: a.file, line: a.line, marker_line: a.line, symbol: a.symbol },
      { file: b.file, line: b.line, marker_line: b.line, symbol: b.symbol },
    ),
  );
  return sites;
}
