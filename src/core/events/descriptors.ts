/**
 * Declarative event-flow descriptors: the zero-pragma way a producer or consumer states
 * the events it moves. Any framework can emit the convention; pragma reads it statically.
 *
 *   defineEventProducer({ queue: "jobs", emits: ["job.queued@1"] })
 *   defineEventProducer({ to: "srn:service:bus", emits: ["ask"] })
 *   defineEventConsumer({ queue: "jobs", consumes: ["job.queued@1"], role: "handle",
 *                         dead_letter_queue: "jobs-dlq" })
 *   defineEventConsumer({ from: "bus", consumes: ["ask"], subjects: ["ask:created"] })
 *
 * The callee may be qualified (`sdk.defineEventProducer(…)`) and may carry type arguments.
 * Its single argument must be an object literal whose values are string literals or arrays
 * of them, with only the keys above: the reader never evaluates code, so a computed value
 * is unreadable (`descriptor-unreadable`) rather than guessed. Pure (zero I/O).
 */

import { EventRole } from "../../contracts/graph-schema";
import { normalizeQueueSrn, normalizeServiceSrn, parseMessageKind } from "../../contracts/srn";
import type { EventConsumerRole, FlowTransport } from "../pragma/consumes";
import { lexTs } from "./lex";
import { readValue, TokenCursor, type StaticValue } from "./static-value";

export const PRODUCER_CALLEE = "defineEventProducer";
export const CONSUMER_CALLEE = "defineEventConsumer";
const CALLEES = new Set([PRODUCER_CALLEE, CONSUMER_CALLEE]);
const PRODUCER_KEYS = new Set(["queue", "to", "emits"]);
const CONSUMER_KEYS = new Set(["queue", "from", "consumes", "subjects", "dead_letter_queue", "role"]);

export interface EventDescriptor {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly direction: "emit" | "consume";
  readonly transport: FlowTransport;
  readonly kinds: readonly string[];
  readonly subjects?: readonly string[];
  readonly dead_letter_queue: string | null;
  readonly role: EventConsumerRole | null;
}

export interface DescriptorError {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly slug: "descriptor-unreadable";
  readonly message: string;
}

export interface DescriptorRead {
  readonly descriptors: EventDescriptor[];
  readonly errors: DescriptorError[];
}

/** Does `text` possibly hold a descriptor? A cheap prefilter before lexing. */
export function mayHoldDescriptor(text: string): boolean {
  return text.includes(PRODUCER_CALLEE) || text.includes(CONSUMER_CALLEE);
}

function strings(v: StaticValue): string[] | null {
  if (v.t === "str") return [v.v];
  if (v.t !== "arr") return null;
  const out: string[] = [];
  for (const i of v.items) {
    if (i.t !== "str") return null;
    if (!out.includes(i.v)) out.push(i.v);
  }
  return out;
}

function symbolBefore(toks: ReturnType<typeof lexTs> & object, at: number): string {
  const a = toks[at - 1];
  const b = toks[at - 2];
  if (a?.kind === "punct" && (a.value === "=" || a.value === ":") && b?.kind === "ident") return b.value;
  return "";
}

/** Read every descriptor call in one source file. */
export function readEventDescriptors(text: string, file: string): DescriptorRead {
  const descriptors: EventDescriptor[] = [];
  const errors: DescriptorError[] = [];
  if (!mayHoldDescriptor(text)) return { descriptors, errors };
  const toks = lexTs(text);
  if (toks === null) {
    errors.push({ file, line: 1, symbol: "", slug: "descriptor-unreadable", message: "the file does not lex whole (an unterminated string, template or comment), so its descriptors cannot be read" });
    return { descriptors, errors };
  }

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || !CALLEES.has(t.value)) continue;
    // Walk back over a qualifier (`a.b.defineEventProducer`).
    let start = i;
    while (start >= 2 && toks[start - 1]!.kind === "punct" && (toks[start - 1]!.value === "." || toks[start - 1]!.value === "?.") && toks[start - 2]!.kind === "ident") {
      start -= 2;
    }
    const prev = toks[start - 1];
    if (prev?.kind === "ident" && (prev.value === "function" || prev.value === "typeof")) continue;
    const c = new TokenCursor(toks, i + 1);
    if (c.isPunct("<") && !c.skipAngles()) continue;
    if (!c.isPunct("(")) continue;
    // `name(…): T {` or `name(…) {` is a method or function signature, not a call.
    c.skipGroup();
    if (c.isPunct("{") || c.isPunct(":") || c.isPunct("=>")) continue;
    c.pos = start;
    const call = readValue(c);
    const symbol = symbolBefore(toks, start);
    const direction = t.value === PRODUCER_CALLEE ? "emit" : "consume";
    const fail = (why: string): void => {
      errors.push({ file, line: t.line, symbol, slug: "descriptor-unreadable", message: `${t.value} at line ${t.line}: ${why}` });
    };
    if (call.t !== "call") {
      fail("the call's arguments are not static");
      continue;
    }
    if (call.args.length !== 1 || call.args[0]!.t !== "obj") {
      fail("pass exactly one object literal");
      continue;
    }
    const allowed = direction === "emit" ? PRODUCER_KEYS : CONSUMER_KEYS;
    const fields = new Map<string, StaticValue>();
    let bad: string | null = null;
    for (const m of call.args[0]!.members) {
      if (m.key === null || m.shorthand) {
        bad = `line ${m.line}: a spread, computed or shorthand member cannot be read statically`;
        break;
      }
      if (!allowed.has(m.key)) {
        bad = `unknown key \`${m.key}\` (allowed: ${[...allowed].join(", ")})`;
        break;
      }
      if (fields.has(m.key)) {
        bad = `duplicate key \`${m.key}\``;
        break;
      }
      fields.set(m.key, m.value);
    }
    if (bad !== null) {
      fail(bad);
      continue;
    }

    const one = (key: string): string | null | undefined => {
      const v = fields.get(key);
      if (v === undefined) return undefined;
      return v.t === "str" ? v.v : null;
    };
    const hopKey = direction === "emit" ? "to" : "from";
    const queue = one("queue");
    const service = one(hopKey);
    if ((queue === undefined) === (service === undefined)) {
      fail(`name exactly one of \`queue\` or \`${hopKey}\``);
      continue;
    }
    let transport: FlowTransport;
    if (queue !== undefined) {
      const q = queue === null ? null : normalizeQueueSrn(queue);
      if (q === null) {
        fail("`queue` is not a string literal naming a valid queue or queue SRN");
        continue;
      }
      transport = { queue: q };
    } else {
      const s = service === null || service === undefined ? null : normalizeServiceSrn(service);
      if (s === null) {
        fail(`\`${hopKey}\` is not a string literal naming a valid service or service SRN`);
        continue;
      }
      transport = { service: s };
    }

    const kindKey = direction === "emit" ? "emits" : "consumes";
    const kv = fields.get(kindKey);
    const kinds = kv === undefined ? null : strings(kv);
    if (kinds === null || kinds.length === 0) {
      fail(`\`${kindKey}\` must be a non-empty array of string literals`);
      continue;
    }
    const badKind = kinds.find((k) => parseMessageKind(k) === null);
    if (badKind !== undefined) {
      fail(`\`${kindKey}\` lists a value that is not a message kind ({a}[.{b}[.{c}]][@<major>])`);
      continue;
    }

    let subjects: string[] | undefined;
    const sv = fields.get("subjects");
    if (sv !== undefined) {
      const s = strings(sv);
      if (s === null || s.length === 0) {
        fail("`subjects` must be a non-empty array of string literals");
        continue;
      }
      subjects = s;
    }
    let dlq: string | null = null;
    const dv = one("dead_letter_queue");
    if (dv !== undefined) {
      dlq = dv === null ? null : normalizeQueueSrn(dv);
      if (dlq === null) {
        fail("`dead_letter_queue` is not a string literal naming a valid queue");
        continue;
      }
    }
    let role: EventConsumerRole | null = null;
    const rv = one("role");
    if (rv !== undefined) {
      const r = EventRole.safeParse(rv);
      if (!r.success) {
        fail(`\`role\` must be one of ${EventRole.options.join(", ")}`);
        continue;
      }
      role = r.data;
    }

    descriptors.push({
      file,
      line: t.line,
      symbol,
      direction,
      transport,
      kinds,
      ...(subjects !== undefined ? { subjects } : {}),
      dead_letter_queue: dlq,
      role,
    });
  }
  return { descriptors, errors };
}
