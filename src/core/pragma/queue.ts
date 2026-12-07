/**
 * `@pragma:queue` pragma family for queue consumers, producers, and DLQ declarations.
 */

import type { QueueSlug } from "../../contracts/errors";
import { normalizeQueueSrn, parseMessageKind } from "../../contracts/srn";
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

export const QUEUE_MARKERS = ["@pragma:queue", "pragma:queue"] as const;
const QUEUE_KEYS = ["dead_letter_queue", "messages", "queue", "role"] as const;
const QUEUE_PRAGMA_IDS = new Set(["python-queue-pragma", "ts-queue-pragma", "tsx-queue-pragma"]);
const QUEUE_MARKER_IDS = new Set(["python-queue-marker", "ts-queue-marker", "tsx-queue-marker"]);

export type QueueEntry = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  queue: string;
  role: "consumer" | "producer";
  dead_letter_queue: string | null;
  messages?: string[];
};

export type QueueError = PragmaError<QueueSlug>;
export type QueueLiftOut = { queues: QueueEntry[]; errors: QueueError[] };

type Parsed = Pick<QueueEntry, "queue" | "role" | "dead_letter_queue" | "messages">;

export function validateQueueBlock(parsed: Record<string, unknown>): Parsed | PragmaDiagnostic<QueueSlug> {
  const unknown = unknownKeys(parsed, QUEUE_KEYS);
  if (unknown.length > 0) {
    return {
      reason: `unknown key(s) in queue block: ${unknown.join(", ")} (allowed: ${QUEUE_KEYS.join(", ")})`,
      slug: "queue-block-malformed",
    };
  }
  if (!("queue" in parsed) || parsed.queue === null) {
    return { reason: "`queue` is required", slug: "queue-block-malformed" };
  }
  if (typeof parsed.queue !== "string") {
    return { reason: `\`queue\` must be a string, got ${yamlKindOf(parsed.queue)}`, slug: "queue-block-malformed" };
  }
  const queue = normalizeQueueSrn(parsed.queue);
  if (!queue) {
    return { reason: `\`queue\` is not a valid queue name or SRN: ${parsed.queue}`, slug: "queue-name-invalid" };
  }

  let role: "consumer" | "producer" = "consumer";
  if ("role" in parsed && parsed.role !== null) {
    if (parsed.role !== "consumer" && parsed.role !== "producer") {
      return { reason: `\`role\` must be "consumer" or "producer", got ${JSON.stringify(parsed.role)}`, slug: "queue-block-malformed" };
    }
    role = parsed.role;
  }

  let dlq: string | null = null;
  if ("dead_letter_queue" in parsed && parsed.dead_letter_queue !== null) {
    if (typeof parsed.dead_letter_queue !== "string") {
      return {
        reason: `\`dead_letter_queue\` must be a string, got ${yamlKindOf(parsed.dead_letter_queue)}`,
        slug: "queue-block-malformed",
      };
    }
    dlq = normalizeQueueSrn(parsed.dead_letter_queue);
    if (!dlq) {
      return {
        reason: `\`dead_letter_queue\` is not a valid queue name or SRN: ${parsed.dead_letter_queue}`,
        slug: "queue-name-invalid",
      };
    }
  }

  let messages: string[] | undefined;
  if ("messages" in parsed && parsed.messages !== null) {
    const raw = Array.isArray(parsed.messages) ? parsed.messages : [parsed.messages];
    if (raw.length === 0) {
      return { reason: "`messages` must be non-empty when authored", slug: "queue-block-malformed" };
    }
    messages = [];
    for (let i = 0; i < raw.length; i++) {
      const m = raw[i];
      if (typeof m !== "string" || !parseMessageKind(m)) {
        return { reason: `\`messages[${i}]\` is not a valid message kind: ${String(m)}`, slug: "queue-block-malformed" };
      }
      messages.push(m);
    }
  }

  return { queue, role, dead_letter_queue: dlq, ...(messages !== undefined ? { messages } : {}) };
}

const QUEUE_FAMILY: PragmaFamily<QueueSlug, Parsed> = {
  markers: QUEUE_MARKERS,
  pragmaRuleIds: QUEUE_PRAGMA_IDS,
  markerRuleIds: QUEUE_MARKER_IDS,
  keys: QUEUE_KEYS,
  validate: validateQueueBlock,
  diagnostics: {
    noMarker: { reason: "no @pragma:queue marker line found in block", slug: "queue-block-malformed" },
    duplicateMarker: { reason: "multiple @pragma:queue markers in one comment block", slug: "queue-duplicate-marker" },
    noBlock: { reason: "@pragma:queue has no indented YAML body", slug: "queue-block-malformed" },
    invalidYaml: (d) => ({ reason: `invalid YAML in queue block: ${d}`, slug: "queue-block-malformed" }),
    notMapping: (k) => ({ reason: `queue block must be a YAML mapping, got ${k}`, slug: "queue-block-malformed" }),
    duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in queue block`, slug: "queue-duplicate-key" }),
    unliftedMarker: (text) =>
      LINE_COMMENT_RE.test(text)
        ? { reason: "@pragma:queue in a // line comment (use a /** */ JSDoc block)", slug: "queue-line-comment" }
        : {
            reason: "@pragma:queue authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
            slug: "queue-marker-unlifted",
          },
  },
};

export function liftQueues(matches: readonly AstGrepMatch[]): QueueLiftOut {
  const pass = openPragmaPass(QUEUE_FAMILY, matches);
  const queues: QueueEntry[] = [];
  const errors: QueueError[] = [];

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
    queues.push({ file, line, marker_line: markerLine, symbol, class: cls, ...res.value });
  }

  errors.push(...pass.reconcile([...queues, ...errors]));
  queues.sort(byPosition);
  errors.sort(byPosition);
  return { queues, errors };
}
