/**
 * `@pragma:uses` / `eris:uses` pragma family.
 */

import type { UsesSlug } from "../../contracts/errors";
import { isSrn } from "../../contracts/srn";
import {
  byPosition,
  LINE_COMMENT_RE,
  openPragmaPass,
  unknownKeys,
  yamlKindOf,
  type AstGrepMatch,
  type PragmaDiagnostic,
  type PragmaError,
  type PragmaFamily,
} from "./core";

export const USES_MARKERS = ["@pragma:uses", "pragma:uses", "eris:uses", "@eris:uses"] as const;
const USES_KEYS = ["uses"] as const;
const USES_PRAGMA_IDS = new Set(["python-uses-pragma", "ts-uses-pragma", "tsx-uses-pragma"]);
const USES_MARKER_IDS = new Set(["python-uses-marker", "ts-uses-marker", "tsx-uses-marker"]);

export type UsesEntry = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  uses: string[];
};

export type UsesError = PragmaError<UsesSlug>;
export type UsesLiftOut = { uses: UsesEntry[]; errors: UsesError[] };

type Parsed = Pick<UsesEntry, "uses">;

export function validateUsesBlock(parsed: Record<string, unknown>): Parsed | PragmaDiagnostic<UsesSlug> {
  const unknown = unknownKeys(parsed, USES_KEYS);
  if (unknown.length > 0) {
    return {
      reason: `unknown key(s) in uses block: ${unknown.join(", ")} (allowed: ${USES_KEYS.join(", ")})`,
      slug: "uses-block-malformed",
    };
  }
  if (!("uses" in parsed) || parsed.uses === null) {
    return { reason: "`uses` is required — name at least one SRN", slug: "uses-block-malformed" };
  }
  const raw = Array.isArray(parsed.uses) ? parsed.uses : [parsed.uses];
  if (raw.length === 0) {
    return { reason: "`uses` must name at least one SRN — an empty list declares nothing", slug: "uses-block-malformed" };
  }
  const uses: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const u = raw[i];
    if (typeof u !== "string") {
      return { reason: `\`uses[${i}]\` must be a string SRN, got ${yamlKindOf(u)}`, slug: "uses-block-malformed" };
    }
    if (!isSrn(u)) {
      return { reason: `\`uses[${i}]\` is not a valid SRN: ${u}`, slug: "uses-srn-invalid" };
    }
    uses.push(u);
  }
  return { uses };
}

const USES_FAMILY: PragmaFamily<UsesSlug, Parsed> = {
  markers: USES_MARKERS,
  pragmaRuleIds: USES_PRAGMA_IDS,
  markerRuleIds: USES_MARKER_IDS,
  keys: USES_KEYS,
  validate: validateUsesBlock,
  diagnostics: {
    noMarker: { reason: "no @pragma:uses marker line found in block", slug: "uses-block-malformed" },
    duplicateMarker: { reason: "multiple @pragma:uses markers in one comment block", slug: "uses-duplicate-marker" },
    noBlock: { reason: "@pragma:uses has no indented YAML body", slug: "uses-block-malformed" },
    invalidYaml: (d) => ({ reason: `invalid YAML in uses block: ${d}`, slug: "uses-block-malformed" }),
    notMapping: (k) => ({ reason: `uses block must be a YAML mapping, got ${k}`, slug: "uses-block-malformed" }),
    duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in uses block`, slug: "uses-duplicate-key" }),
    unliftedMarker: (text) =>
      LINE_COMMENT_RE.test(text)
        ? { reason: "@pragma:uses in a // line comment (use a /** */ JSDoc block)", slug: "uses-line-comment" }
        : {
            reason: "@pragma:uses authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
            slug: "uses-marker-unlifted",
          },
  },
};

export function liftUses(matches: readonly AstGrepMatch[]): UsesLiftOut {
  const pass = openPragmaPass(USES_FAMILY, matches);
  const uses: UsesEntry[] = [];
  const errors: UsesError[] = [];

  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const text = m.text ?? "";
    const single = m.metaVariables?.single ?? {};
    const cls = single.CLASS?.text ?? null;
    const bare = single.SYMBOL?.text ?? "";
    const symbol = cls ? `${cls}.${bare}` : bare;

    const res = pass.read(text);
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    uses.push({ file, line, marker_line: markerLine, symbol, class: cls, ...res.value });
  }

  errors.push(...pass.reconcile([...uses, ...errors]));
  uses.sort(byPosition);
  errors.sort(byPosition);
  return { uses, errors };
}
