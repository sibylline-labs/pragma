/**
 * `@pragma:key` / `eris:key` pragma family lifter.
 */

import type { KeySlug } from "../../contracts/errors";
import { KeyType } from "../../contracts/graph-schema";
import { CREATED_AT_RE, KEY_CATEGORIES, TRUST_BOUNDARIES } from "../../contracts/manifest-schema";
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
import {
  createCommentIndex,
  indexDeclEnds,
  KEY_MARKERS,
  parseAliasLiteral,
  parseTsMemberName,
  pythonPragmaText,
  type SourceReader,
} from "./key-python";

const KEY_TYPES: readonly string[] = KeyType.options;
const KEY_KEYS = [
  "category",
  "consumed_by",
  "created_at",
  "owner",
  "required",
  "srn",
  "trust_boundary",
  "type",
] as const;

const KEY_PRAGMA_IDS = new Set(["python-key-pragma", "ts-key-pragma", "tsx-key-pragma"]);
const KEY_MARKER_IDS = new Set(["python-key-marker", "ts-key-marker", "tsx-key-marker"]);

export type KeyEntry = {
  file: string;
  line: number;
  marker_line: number;
  key: string;
  symbol: string;
  class: string | null;
  type: "secret" | "plain" | "tf";
  owner: string;
  required?: boolean;
  srn: string | null;
  category: string | null;
  trust_boundary: string | null;
  consumed_by?: string[];
  created_at: string | null;
};

export type KeyError = PragmaError<KeySlug>;
export type KeyLiftOut = { keys: KeyEntry[]; errors: KeyError[] };

type Parsed = Omit<KeyEntry, "file" | "line" | "marker_line" | "key" | "symbol" | "class">;

export function validateKeyBlock(parsed: Record<string, unknown>): Parsed | PragmaDiagnostic<KeySlug> {
  const unknown = unknownKeys(parsed, KEY_KEYS);
  if (unknown.length > 0) {
    return {
      reason: `unknown key(s) in key block: ${unknown.join(", ")} (allowed: ${KEY_KEYS.join(", ")})`,
      slug: "key-block-malformed",
    };
  }
  if (!("type" in parsed) || parsed.type === null) {
    return { reason: "`type` is required (`secret`, `plain`, or `tf`)", slug: "key-block-malformed" };
  }
  if (typeof parsed.type !== "string") {
    return { reason: `\`type\` must be a string, got ${yamlKindOf(parsed.type)}`, slug: "key-block-malformed" };
  }
  if (!KEY_TYPES.includes(parsed.type)) {
    return { reason: `\`type\` must be one of ${KEY_TYPES.join(", ")}, got ${parsed.type}`, slug: "key-enum-invalid" };
  }

  if (!("owner" in parsed) || parsed.owner === null) {
    return { reason: "`owner` is required", slug: "key-block-malformed" };
  }
  if (typeof parsed.owner !== "string" || parsed.owner.trim() === "") {
    return { reason: `\`owner\` must be a non-empty string, got ${yamlKindOf(parsed.owner)}`, slug: "key-block-malformed" };
  }

  let required: boolean | undefined;
  if ("required" in parsed && parsed.required !== null) {
    if (typeof parsed.required !== "boolean") {
      return { reason: `\`required\` must be boolean, got ${yamlKindOf(parsed.required)}`, slug: "key-block-malformed" };
    }
    required = parsed.required;
  }

  let srn: string | null = null;
  if ("srn" in parsed && parsed.srn !== null) {
    if (typeof parsed.srn !== "string") {
      return { reason: `\`srn\` must be a string SRN, got ${yamlKindOf(parsed.srn)}`, slug: "key-block-malformed" };
    }
    if (!isSrn(parsed.srn)) {
      return { reason: `\`srn\` is not a valid SRN: ${parsed.srn}`, slug: "key-srn-invalid" };
    }
    srn = parsed.srn;
  }

  let category: string | null = null;
  if ("category" in parsed && parsed.category !== null) {
    if (typeof parsed.category !== "string") {
      return { reason: `\`category\` must be a string, got ${yamlKindOf(parsed.category)}`, slug: "key-block-malformed" };
    }
    if (!(KEY_CATEGORIES as readonly string[]).includes(parsed.category)) {
      return { reason: `\`category\` must be one of ${KEY_CATEGORIES.join(", ")}, got ${parsed.category}`, slug: "key-enum-invalid" };
    }
    category = parsed.category;
  }

  let trustBoundary: string | null = null;
  if ("trust_boundary" in parsed && parsed.trust_boundary !== null) {
    if (typeof parsed.trust_boundary !== "string") {
      return { reason: `\`trust_boundary\` must be a string, got ${yamlKindOf(parsed.trust_boundary)}`, slug: "key-block-malformed" };
    }
    if (!(TRUST_BOUNDARIES as readonly string[]).includes(parsed.trust_boundary)) {
      return {
        reason: `\`trust_boundary\` must be one of ${TRUST_BOUNDARIES.join(", ")}, got ${parsed.trust_boundary}`,
        slug: "key-enum-invalid",
      };
    }
    trustBoundary = parsed.trust_boundary;
  }

  let consumedBy: string[] | undefined;
  if ("consumed_by" in parsed && parsed.consumed_by !== null) {
    const raw = Array.isArray(parsed.consumed_by) ? parsed.consumed_by : [parsed.consumed_by];
    consumedBy = [];
    for (let i = 0; i < raw.length; i++) {
      const item = raw[i];
      if (typeof item !== "string") {
        return { reason: `\`consumed_by[${i}]\` must be a string SRN, got ${yamlKindOf(item)}`, slug: "key-block-malformed" };
      }
      if (!isSrn(item)) {
        return { reason: `\`consumed_by[${i}]\` is not a valid SRN: ${item}`, slug: "key-srn-invalid" };
      }
      consumedBy.push(item);
    }
  }

  let createdAt: string | null = null;
  if ("created_at" in parsed && parsed.created_at !== null) {
    const rawDate = parsed.created_at instanceof Date ? parsed.created_at.toISOString().slice(0, 10) : parsed.created_at;
    if (typeof rawDate !== "string") {
      return { reason: `\`created_at\` must be YYYY-MM-DD, got ${yamlKindOf(parsed.created_at)}`, slug: "key-block-malformed" };
    }
    if (!CREATED_AT_RE.test(rawDate)) {
      return { reason: `\`created_at\` must match YYYY-MM-DD, got ${rawDate}`, slug: "key-enum-invalid" };
    }
    createdAt = rawDate;
  }

  return {
    type: parsed.type as "secret" | "plain" | "tf",
    owner: parsed.owner.trim(),
    ...(required !== undefined ? { required } : {}),
    srn,
    category,
    trust_boundary: trustBoundary,
    ...(consumedBy !== undefined ? { consumed_by: consumedBy } : {}),
    created_at: createdAt,
  };
}

const KEY_FAMILY: PragmaFamily<KeySlug, Parsed> = {
  markers: KEY_MARKERS,
  pragmaRuleIds: KEY_PRAGMA_IDS,
  markerRuleIds: KEY_MARKER_IDS,
  keys: KEY_KEYS,
  validate: validateKeyBlock,
  diagnostics: {
    noMarker: { reason: "no @pragma:key marker line found in block", slug: "key-block-malformed" },
    duplicateMarker: { reason: "multiple @pragma:key markers in one comment block", slug: "key-duplicate-marker" },
    noBlock: { reason: "@pragma:key has no indented YAML body", slug: "key-block-malformed" },
    invalidYaml: (d) => ({ reason: `invalid YAML in key block: ${d}`, slug: "key-block-malformed" }),
    notMapping: (k) => ({ reason: `key block must be a YAML mapping, got ${k}`, slug: "key-block-malformed" }),
    duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in key block`, slug: "key-duplicate-key" }),
    unliftedMarker: (text) =>
      LINE_COMMENT_RE.test(text)
        ? { reason: "@pragma:key in a // line comment (use a /** */ JSDoc block)", slug: "key-line-comment" }
        : {
            reason: "@pragma:key authored here could not be lifted (must sit directly above a Python settings Field(alias=...) or TS type/interface property)",
            slug: "key-marker-unlifted",
          },
  },
};

export function liftKeys(matches: readonly AstGrepMatch[], source?: SourceReader): KeyLiftOut {
  const pass = openPragmaPass(KEY_FAMILY, matches);
  const pyPragmas = pass.pragmas.filter((m) => m.ruleId === "python-key-pragma");
  const comments = createCommentIndex(source);
  const declEnds = indexDeclEnds(pyPragmas);

  const keys: KeyEntry[] = [];
  const errors: KeyError[] = [];

  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const single = m.metaVariables?.single ?? {};

    if (m.ruleId === "python-key-pragma") {
      const cls = single.CLASS?.text ?? null;
      const field = single.FIELD?.text ?? "";
      const symbol = cls ? `${cls}.${field}` : field;
      const run = pythonPragmaText(file, line, comments, declEnds);
      if (!run) {
        errors.push({
          file,
          line,
          marker_line: line,
          symbol,
          message: `line ${line}: could not read preceding # comment run for ${symbol}`,
          slug: "key-marker-unlifted",
        });
        continue;
      }
      const res = pass.read(run.text);
      const markerLine = res.markerIndex === null ? run.startLine : run.startLine + res.markerIndex;
      const aliasRaw = single.ALIAS?.text ?? "";
      const alias = parseAliasLiteral(aliasRaw);
      if (!alias) {
        errors.push({
          file,
          line,
          marker_line: markerLine,
          symbol,
          message: `line ${markerLine}: computed or non-literal alias (${aliasRaw}) on ${symbol}; use a plain string literal`,
          slug: "key-alias-computed",
        });
        continue;
      }
      if ("reason" in res) {
        errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
        continue;
      }
      keys.push({ file, line, marker_line: markerLine, key: alias, symbol, class: cls, ...res.value });
      continue;
    }

    const typeName = single.TYPE?.text ?? null;
    const keyRaw = single.KEY?.text ?? "";
    const keyName = parseTsMemberName(keyRaw);
    const symbol = typeName ? `${typeName}.${keyName ?? keyRaw}` : (keyName ?? keyRaw);
    const res = pass.read(m.text ?? "");
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if (!keyName) {
      errors.push({
        file,
        line,
        marker_line: markerLine,
        symbol,
        message: `line ${markerLine}: computed property name (${keyRaw}) is not a valid env key`,
        slug: "key-alias-computed",
      });
      continue;
    }
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    keys.push({ file, line, marker_line: markerLine, key: keyName, symbol, class: typeName, ...res.value });
  }

  errors.push(...pass.reconcile([...keys, ...errors]));
  keys.sort(byPosition);
  errors.sort(byPosition);
  return { keys, errors };
}
