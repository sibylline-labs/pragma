/**
 * `@pragma:consumes` / `eris:consumes` pragma family: a handler that consumes typed
 * events from a queue (`queue:`) or from a service such as a bus (`from:`).
 */

import type { ConsumesSlug } from "../../contracts/errors";
import { EventRole } from "../../contracts/graph-schema";
import { normalizeQueueSrn, normalizeServiceSrn, parseMessageKind } from "../../contracts/srn";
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

export const CONSUMES_MARKERS = ["@pragma:consumes", "pragma:consumes", "eris:consumes", "@eris:consumes"] as const;
const CONSUMES_KEYS = ["consumes", "dead_letter_queue", "from", "queue", "role", "subjects"] as const;
const CONSUMES_PRAGMA_IDS = new Set(["python-consumes-pragma", "ts-consumes-pragma", "tsx-consumes-pragma"]);
const CONSUMES_MARKER_IDS = new Set(["python-consumes-marker", "ts-consumes-marker", "tsx-consumes-marker"]);

export type EventConsumerRole = (typeof EventRole.options)[number];

/** Where consumed events arrive from: a queue SRN or a service SRN (a bus). */
export type FlowTransport = { readonly queue: string } | { readonly service: string };

export type ConsumesEntry = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  transport: FlowTransport;
  consumes: string[];
  subjects?: string[];
  dead_letter_queue: string | null;
  role: EventConsumerRole | null;
};

export type ConsumesError = PragmaError<ConsumesSlug>;
export type ConsumesLiftOut = { consumes: ConsumesEntry[]; errors: ConsumesError[] };

type Parsed = Pick<ConsumesEntry, "transport" | "consumes" | "subjects" | "dead_letter_queue" | "role">;

function stringList(raw: unknown, key: string): string[] | PragmaDiagnostic<ConsumesSlug> {
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) return { reason: `\`${key}\` must be non-empty`, slug: "consumes-block-malformed" };
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (typeof v !== "string" || v.trim() === "") {
      return { reason: `\`${key}[${i}]\` must be a non-empty string, got ${yamlKindOf(v)}`, slug: "consumes-block-malformed" };
    }
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

export function validateConsumesBlock(parsed: Record<string, unknown>): Parsed | PragmaDiagnostic<ConsumesSlug> {
  const unknown = unknownKeys(parsed, CONSUMES_KEYS);
  if (unknown.length > 0) {
    return {
      reason: `unknown key(s) in consumes block: ${unknown.join(", ")} (allowed: ${CONSUMES_KEYS.join(", ")})`,
      slug: "consumes-block-malformed",
    };
  }
  const hasQueue = "queue" in parsed && parsed.queue !== null;
  const hasFrom = "from" in parsed && parsed.from !== null;
  if (hasQueue === hasFrom) {
    return { reason: "name exactly one of `queue:` or `from:`", slug: "consumes-block-malformed" };
  }
  let transport: FlowTransport;
  if (hasQueue) {
    const q = typeof parsed.queue === "string" ? normalizeQueueSrn(parsed.queue) : null;
    if (!q) return { reason: `\`queue\` is not a valid queue name or SRN: ${String(parsed.queue)}`, slug: "consumes-transport-invalid" };
    transport = { queue: q };
  } else {
    const s = typeof parsed.from === "string" ? normalizeServiceSrn(parsed.from) : null;
    if (!s) return { reason: `\`from\` is not a valid service name or SRN: ${String(parsed.from)}`, slug: "consumes-transport-invalid" };
    transport = { service: s };
  }

  if (!("consumes" in parsed) || parsed.consumes === null) {
    return { reason: "`consumes` is required — name at least one message kind", slug: "consumes-block-malformed" };
  }
  const kinds = stringList(parsed.consumes, "consumes");
  if (!Array.isArray(kinds)) return kinds;
  for (const k of kinds) {
    if (!parseMessageKind(k)) {
      return { reason: `\`consumes\` entry is not a valid message kind ({a}[.{b}[.{c}]][@<major>]): ${k}`, slug: "consumes-kind-invalid" };
    }
  }

  let subjects: string[] | undefined;
  if ("subjects" in parsed && parsed.subjects !== null) {
    const s = stringList(parsed.subjects, "subjects");
    if (!Array.isArray(s)) return s;
    subjects = s;
  }

  let dlq: string | null = null;
  if ("dead_letter_queue" in parsed && parsed.dead_letter_queue !== null) {
    dlq = typeof parsed.dead_letter_queue === "string" ? normalizeQueueSrn(parsed.dead_letter_queue) : null;
    if (!dlq) {
      return { reason: `\`dead_letter_queue\` is not a valid queue name or SRN: ${String(parsed.dead_letter_queue)}`, slug: "consumes-transport-invalid" };
    }
  }

  let role: EventConsumerRole | null = null;
  if ("role" in parsed && parsed.role !== null) {
    const r = EventRole.safeParse(parsed.role);
    if (!r.success) {
      return { reason: `\`role\` must be one of ${EventRole.options.join(", ")}, got ${JSON.stringify(parsed.role)}`, slug: "consumes-block-malformed" };
    }
    role = r.data;
  }

  return { transport, consumes: kinds, ...(subjects !== undefined ? { subjects } : {}), dead_letter_queue: dlq, role };
}

const CONSUMES_FAMILY: PragmaFamily<ConsumesSlug, Parsed> = {
  markers: CONSUMES_MARKERS,
  pragmaRuleIds: CONSUMES_PRAGMA_IDS,
  markerRuleIds: CONSUMES_MARKER_IDS,
  keys: CONSUMES_KEYS,
  validate: validateConsumesBlock,
  diagnostics: {
    noMarker: { reason: "no @pragma:consumes marker line found in block", slug: "consumes-block-malformed" },
    duplicateMarker: { reason: "multiple @pragma:consumes markers in one comment block", slug: "consumes-duplicate-marker" },
    noBlock: { reason: "@pragma:consumes has no indented YAML body", slug: "consumes-block-malformed" },
    invalidYaml: (d) => ({ reason: `invalid YAML in consumes block: ${d}`, slug: "consumes-block-malformed" }),
    notMapping: (k) => ({ reason: `consumes block must be a YAML mapping, got ${k}`, slug: "consumes-block-malformed" }),
    duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in consumes block`, slug: "consumes-duplicate-key" }),
    unliftedMarker: (text) =>
      LINE_COMMENT_RE.test(text)
        ? { reason: "@pragma:consumes in a // line comment (use a /** */ JSDoc block)", slug: "consumes-line-comment" }
        : {
            reason: "@pragma:consumes authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
            slug: "consumes-marker-unlifted",
          },
  },
};

export function liftConsumes(matches: readonly AstGrepMatch[]): ConsumesLiftOut {
  const pass = openPragmaPass(CONSUMES_FAMILY, matches);
  const consumes: ConsumesEntry[] = [];
  const errors: ConsumesError[] = [];

  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const single = m.metaVariables?.single ?? {};
    const cls = single.CLASS?.text ?? null;
    const bare = single.SYMBOL?.text ?? "";
    const symbol = cls ? `${cls}.${bare}` : bare;

    const res = pass.read(m.text ?? "");
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    consumes.push({ file, line, marker_line: markerLine, symbol, class: cls, ...res.value });
  }

  errors.push(...pass.reconcile([...consumes, ...errors]));
  consumes.sort(byPosition);
  errors.sort(byPosition);
  return { consumes, errors };
}
