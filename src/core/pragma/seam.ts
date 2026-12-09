/**
 * `@pragma:calls` / `@pragma:seam` / `eris:seam` pragma family.
 */

import type { SeamSlug } from "../../contracts/errors";
import { isSrn, OBJECT_NAME_RE, OBJECT_SRN_RE, parseMessageKind } from "../../contracts/srn";
import {
  indexObjectRegistry,
  resolveObjectName,
  type ObjectRef,
  type ObjectRegistry,
} from "./acts";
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

export const SEAM_MARKERS = [
  "@pragma:calls",
  "pragma:calls",
  "@pragma:seam",
  "pragma:seam",
  "eris:seam",
  "@eris:seam",
] as const;

const SEAM_KEYS = ["calls", "carries", "contract", "events", "gated_by", "via"] as const;
const SEAM_PRAGMA_IDS = new Set(["python-seam-pragma", "ts-seam-pragma", "tsx-seam-pragma"]);
const SEAM_MARKER_IDS = new Set(["python-seam-marker", "ts-seam-marker", "tsx-seam-marker"]);
const NO_OBJECTS = indexObjectRegistry([], "seam lift");

export type SeamCarried = {
  object: string | null;
  form: string;
  object_unresolved?: string;
};

export type SeamEntry = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  calls: string;
  via: string | null;
  gated_by?: string[];
  contract: string | null;
  carries?: SeamCarried[];
  /** Message kinds this hop relays. */
  events?: string[];
};

export type SeamError = PragmaError<SeamSlug>;
export type SeamLiftOut = { seams: SeamEntry[]; errors: SeamError[] };

type Parsed = Omit<SeamEntry, "file" | "line" | "marker_line" | "symbol" | "class">;

function parseCarriedItem(raw: unknown, idx: number, registry: ObjectRegistry): SeamCarried | PragmaDiagnostic<SeamSlug> {
  if (typeof raw !== "string") {
    return { reason: `\`carries[${idx}]\` must be a string (<object>@<form>), got ${yamlKindOf(raw)}`, slug: "seam-block-malformed" };
  }
  const at = raw.lastIndexOf("@");
  if (at <= 0 || at === raw.length - 1) {
    return { reason: `\`carries[${idx}]\` must be <object>@<form>, got ${raw}`, slug: "seam-block-malformed" };
  }
  const objRaw = raw.slice(0, at);
  const form = raw.slice(at + 1);
  if (!OBJECT_NAME_RE.test(form)) {
    return { reason: `\`carries[${idx}]\` has invalid form name: ${form}`, slug: "seam-block-malformed" };
  }
  if (objRaw.startsWith("srn:")) {
    if (!OBJECT_SRN_RE.test(objRaw) || !isSrn(objRaw)) {
      return { reason: `\`carries[${idx}]\` object is not a valid object SRN: ${objRaw}`, slug: "seam-srn-invalid" };
    }
    return { object: objRaw, form };
  }
  if (!OBJECT_NAME_RE.test(objRaw)) {
    return { reason: `\`carries[${idx}]\` object is invalid: ${objRaw}`, slug: "seam-srn-invalid" };
  }
  const res = resolveObjectName(registry, objRaw);
  return res.kind === "hit" ? { object: res.srn, form } : { object: null, form, object_unresolved: objRaw };
}

export function validateSeamBlock(
  parsed: Record<string, unknown>,
  registry: ObjectRegistry = NO_OBJECTS,
): Parsed | PragmaDiagnostic<SeamSlug> {
  const unknown = unknownKeys(parsed, SEAM_KEYS);
  if (unknown.length > 0) {
    return {
      reason: `unknown key(s) in calls/seam block: ${unknown.join(", ")} (allowed: ${SEAM_KEYS.join(", ")})`,
      slug: "seam-block-malformed",
    };
  }
  if (!("calls" in parsed) || parsed.calls === null) {
    return { reason: "`calls` is required — name the target SRN", slug: "seam-block-malformed" };
  }
  if (typeof parsed.calls !== "string") {
    return { reason: `\`calls\` must be a string SRN, got ${yamlKindOf(parsed.calls)}`, slug: "seam-block-malformed" };
  }
  if (!isSrn(parsed.calls)) {
    return { reason: `\`calls\` is not a valid SRN: ${parsed.calls}`, slug: "seam-srn-invalid" };
  }

  let via: string | null = null;
  if ("via" in parsed && parsed.via !== null) {
    if (typeof parsed.via !== "string" || parsed.via.trim() === "") {
      return { reason: `\`via\` must be a non-empty string, got ${yamlKindOf(parsed.via)}`, slug: "seam-block-malformed" };
    }
    via = parsed.via;
  }

  let contract: string | null = null;
  if ("contract" in parsed && parsed.contract !== null) {
    if (typeof parsed.contract !== "string") {
      return { reason: `\`contract\` must be a string SRN, got ${yamlKindOf(parsed.contract)}`, slug: "seam-block-malformed" };
    }
    if (!isSrn(parsed.contract)) {
      return { reason: `\`contract\` is not a valid SRN: ${parsed.contract}`, slug: "seam-srn-invalid" };
    }
    contract = parsed.contract;
  }

  let gatedBy: string[] | undefined;
  if ("gated_by" in parsed && parsed.gated_by !== null) {
    const list = Array.isArray(parsed.gated_by) ? parsed.gated_by : [parsed.gated_by];
    gatedBy = [];
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (typeof g !== "string") {
        return { reason: `\`gated_by[${i}]\` must be a string SRN, got ${yamlKindOf(g)}`, slug: "seam-block-malformed" };
      }
      if (!isSrn(g)) {
        return { reason: `\`gated_by[${i}]\` is not a valid SRN: ${g}`, slug: "seam-srn-invalid" };
      }
      gatedBy.push(g);
    }
  }

  let carries: SeamCarried[] | undefined;
  if ("carries" in parsed && parsed.carries !== null) {
    const raw = Array.isArray(parsed.carries) ? parsed.carries : [parsed.carries];
    if (raw.length === 0) {
      return { reason: "`carries` must be non-empty when authored", slug: "seam-block-malformed" };
    }
    carries = [];
    for (let i = 0; i < raw.length; i++) {
      const item = parseCarriedItem(raw[i], i, registry);
      if ("reason" in item) return item;
      carries.push(item);
    }
  }

  let events: string[] | undefined;
  if ("events" in parsed && parsed.events !== null) {
    const raw = Array.isArray(parsed.events) ? parsed.events : [parsed.events];
    if (raw.length === 0) {
      return { reason: "`events` must be non-empty when authored", slug: "seam-block-malformed" };
    }
    events = [];
    for (let i = 0; i < raw.length; i++) {
      const e = raw[i];
      if (typeof e !== "string" || !parseMessageKind(e)) {
        return { reason: `\`events[${i}]\` is not a valid message kind: ${String(e)}`, slug: "seam-block-malformed" };
      }
      if (!events.includes(e)) events.push(e);
    }
  }

  return {
    calls: parsed.calls,
    via,
    ...(gatedBy !== undefined ? { gated_by: gatedBy } : {}),
    contract,
    ...(carries !== undefined ? { carries } : {}),
    ...(events !== undefined ? { events } : {}),
  };
}

function buildSeamFamily(registry: ObjectRegistry): PragmaFamily<SeamSlug, Parsed> {
  return {
    markers: SEAM_MARKERS,
    pragmaRuleIds: SEAM_PRAGMA_IDS,
    markerRuleIds: SEAM_MARKER_IDS,
    keys: SEAM_KEYS,
    validate: (p) => validateSeamBlock(p, registry),
    diagnostics: {
      noMarker: { reason: "no @pragma:calls / @pragma:seam marker line found in block", slug: "seam-block-malformed" },
      duplicateMarker: { reason: "multiple call/seam pragma markers in one comment block", slug: "seam-duplicate-marker" },
      noBlock: { reason: "@pragma:calls has no indented YAML body", slug: "seam-block-malformed" },
      invalidYaml: (d) => ({ reason: `invalid YAML in calls/seam block: ${d}`, slug: "seam-block-malformed" }),
      notMapping: (k) => ({ reason: `calls/seam block must be a YAML mapping, got ${k}`, slug: "seam-block-malformed" }),
      duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in calls/seam block`, slug: "seam-duplicate-key" }),
      unliftedMarker: (text) =>
        LINE_COMMENT_RE.test(text)
          ? { reason: "@pragma:calls in a // line comment (use a /** */ JSDoc block)", slug: "seam-line-comment" }
          : {
              reason: "@pragma:calls authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
              slug: "seam-marker-unlifted",
            },
    },
  };
}

export function liftSeams(matches: readonly AstGrepMatch[], objects: readonly ObjectRef[] = []): SeamLiftOut {
  const registry = indexObjectRegistry(objects, "seam lift");
  const pass = openPragmaPass(buildSeamFamily(registry), matches);
  const seams: SeamEntry[] = [];
  const errors: SeamError[] = [];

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
    seams.push({ file, line, marker_line: markerLine, symbol, class: cls, ...res.value });
  }

  errors.push(...pass.reconcile([...seams, ...errors]));
  seams.sort(byPosition);
  errors.sort(byPosition);
  return { seams, errors };
}
