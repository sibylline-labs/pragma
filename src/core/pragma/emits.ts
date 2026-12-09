/**
 * `@pragma:emits` / `eris:emits` pragma family (CDC events and queue sends).
 */

import type { EmitsSlug } from "../../contracts/errors";
import {
  EVENT_NAME_RE,
  EVENT_SRN_RE,
  eventSrn,
  isSrn,
  normalizeQueueSrn,
  parseMessageKind,
  SERVICE_NAME_RE,
} from "../../contracts/srn";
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

export const EMITS_MARKERS = ["@pragma:emits", "pragma:emits", "eris:emits", "@eris:emits"] as const;
const EMITS_KEYS = ["emits", "queue"] as const;
const EMITS_PRAGMA_IDS = new Set(["python-emits-pragma", "ts-emits-pragma", "tsx-emits-pragma"]);
const EMITS_MARKER_IDS = new Set(["python-emits-marker", "ts-emits-marker", "tsx-emits-marker"]);

export type EmitsSite = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  outer: string | null;
};

export type CdcEmits = { transport: "cdc"; emits: string[] };
export type QueueEmits = { transport: "queue"; queue: string; messages: string[] };
export type EmitsEntry = EmitsSite & (CdcEmits | QueueEmits);
export type EmitsError = PragmaError<EmitsSlug>;
export type EmitsLiftOut = { emits: EmitsEntry[]; errors: EmitsError[] };

type Parsed = CdcEmits | QueueEmits;

export function validateEmitsBlock(
  parsed: Record<string, unknown>,
  owner: string | null,
): Parsed | PragmaDiagnostic<EmitsSlug> {
  const unknown = unknownKeys(parsed, EMITS_KEYS);
  if (unknown.length > 0) {
    const viaHint = unknown.includes("via")
      ? " — transport is inferred from `queue:` presence; omit `via`"
      : "";
    return {
      reason: `unknown key(s) in emits block: ${unknown.join(", ")} (allowed: ${EMITS_KEYS.join(", ")})${viaHint}`,
      slug: "emits-block-malformed",
    };
  }
  if (!("emits" in parsed) || parsed.emits === null) {
    return { reason: "`emits` is required — name at least one event or message kind", slug: "emits-block-malformed" };
  }
  const rawList = Array.isArray(parsed.emits) ? parsed.emits : [parsed.emits];
  if (rawList.length === 0) {
    return { reason: "`emits` must name at least one entry — empty list is invalid", slug: "emits-block-malformed" };
  }

  const hasQueue = "queue" in parsed && parsed.queue !== null;
  if (hasQueue) {
    if (typeof parsed.queue !== "string") {
      return { reason: `\`queue\` must be a string, got ${yamlKindOf(parsed.queue)}`, slug: "emits-block-malformed" };
    }
    const queue = normalizeQueueSrn(parsed.queue);
    if (!queue) {
      return { reason: `\`queue\` is not a valid queue name or SRN: ${parsed.queue}`, slug: "emits-queue-invalid" };
    }
    const messages: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (typeof item !== "string") {
        return { reason: `\`emits[${i}]\` must be a string message kind, got ${yamlKindOf(item)}`, slug: "emits-block-malformed" };
      }
      if (!parseMessageKind(item)) {
        return {
          reason: `\`emits[${i}]\` is not a valid queue message kind ({a}[.{b}[.{c}]][@<major>]): ${item}`,
          slug: "emits-event-invalid",
        };
      }
      if (seen.has(item)) {
        return { reason: `duplicate message kind \`${item}\` in emits block`, slug: "emits-duplicate-event" };
      }
      seen.add(item);
      messages.push(item);
    }
    return { transport: "queue", queue, messages };
  }

  const events: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (typeof item !== "string") {
      return { reason: `\`emits[${i}]\` must be a string event name or SRN, got ${yamlKindOf(item)}`, slug: "emits-block-malformed" };
    }
    let norm: string;
    if (item.startsWith("srn:")) {
      const m = EVENT_SRN_RE.exec(item);
      if (!m || !EVENT_NAME_RE.test(m[2]!) || !isSrn(item)) {
        return { reason: `\`emits[${i}]\` is not a valid event contract SRN: ${item}`, slug: "emits-event-invalid" };
      }
      norm = item;
    } else {
      if (!EVENT_NAME_RE.test(item)) {
        return { reason: `\`emits[${i}]\` must match {domain}.{entity}.{action}, got ${item}`, slug: "emits-event-invalid" };
      }
      if (!owner || !SERVICE_NAME_RE.test(owner)) {
        return {
          reason: `bare event \`${item}\` requires a manifest declaring \`discover.events\` (or a full event contract SRN)`,
          slug: "emits-owner-unresolved",
        };
      }
      norm = eventSrn(owner, item);
    }
    if (seen.has(norm)) {
      return { reason: `duplicate event \`${norm}\` in emits block`, slug: "emits-duplicate-event" };
    }
    seen.add(norm);
    events.push(norm);
  }
  return { transport: "cdc", emits: events };
}

function buildEmitsFamily(owner: string | null): PragmaFamily<EmitsSlug, Parsed> {
  return {
    markers: EMITS_MARKERS,
    pragmaRuleIds: EMITS_PRAGMA_IDS,
    markerRuleIds: EMITS_MARKER_IDS,
    keys: EMITS_KEYS,
    validate: (p) => validateEmitsBlock(p, owner),
    diagnostics: {
      noMarker: { reason: "no @pragma:emits marker line found in block", slug: "emits-block-malformed" },
      duplicateMarker: { reason: "multiple @pragma:emits markers in one comment block", slug: "emits-duplicate-marker" },
      noBlock: { reason: "@pragma:emits has no indented YAML body", slug: "emits-block-malformed" },
      invalidYaml: (d) => ({ reason: `invalid YAML in emits block: ${d}`, slug: "emits-block-malformed" }),
      notMapping: (k) => ({ reason: `emits block must be a YAML mapping, got ${k}`, slug: "emits-block-malformed" }),
      duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in emits block`, slug: "emits-duplicate-key" }),
      unliftedMarker: (text) =>
        LINE_COMMENT_RE.test(text)
          ? { reason: "@pragma:emits in a // line comment (use a /** */ JSDoc block)", slug: "emits-line-comment" }
          : {
              reason: "@pragma:emits authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
              slug: "emits-marker-unlifted",
            },
    },
  };
}

export function liftEmits(matches: readonly AstGrepMatch[], owner: string | null = null): EmitsLiftOut {
  const pass = openPragmaPass(buildEmitsFamily(owner), matches);
  const emits: EmitsEntry[] = [];
  const errors: EmitsError[] = [];

  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const single = m.metaVariables?.single ?? {};
    const cls = single.CLASS?.text ?? null;
    const outer = single.OUTER?.text ?? null;
    const bare = single.SYMBOL?.text ?? "";
    const symbol = [cls, outer, bare].filter(Boolean).join(".");

    const res = pass.read(m.text ?? "");
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    emits.push({ file, line, marker_line: markerLine, symbol, class: cls, outer, ...res.value });
  }

  errors.push(...pass.reconcile([...emits, ...errors]));
  emits.sort(byPosition);
  errors.sort(byPosition);
  return { emits, errors };
}
