/**
 * Declarative door descriptors: the zero-pragma way a router, a route table or a module states
 * an external door. Any framework can emit the convention; pragma reads it statically.
 *
 *   defineEntrypoint({
 *     door: "webhook-github",
 *     exposure: "webhook",
 *     auth: [{ kind: "delegated", verified_by: "ingest-github" }],
 *     principals: ["vendor"],
 *   })
 *
 * The callee may be qualified (`sdk.defineEntrypoint(…)`), carry type arguments, and sit
 * anywhere an expression can (a module-level `const`, a router's options). Its single argument
 * must be an object literal of string literals, arrays and nested object literals: the reader
 * never evaluates code, so a computed value is `descriptor-unreadable`, never guessed.
 * Pure (zero I/O).
 */

import type { DescriptorError } from "../events/descriptors";
import { findDescriptorCalls } from "../events/calls";
import { lexTs } from "../events/lex";
import type { StaticValue } from "../events/static-value";
import { validateDoorFields } from "./fields";
import type { DoorSite } from "./types";

export const ENTRYPOINT_CALLEE = "defineEntrypoint";
const CALLEES = new Set([ENTRYPOINT_CALLEE]);

export interface DoorDescriptorError extends Omit<DescriptorError, "slug"> {
  readonly slug: DescriptorError["slug"] | "entry-block-malformed" | "entry-vocab-unknown" | "entry-srn-invalid";
}

export interface DoorDescriptorRead {
  readonly doors: DoorSite[];
  readonly errors: DoorDescriptorError[];
}

export function mayHoldDoorDescriptor(text: string): boolean {
  return text.includes(ENTRYPOINT_CALLEE);
}

/** A static value as plain data, or the line of the first element that is not literal. */
function plain(v: StaticValue): { ok: unknown } | { opaqueAt: number } {
  if (v.t === "str") return { ok: v.v };
  if (v.t === "arr") {
    const out: unknown[] = [];
    for (const i of v.items) {
      const r = plain(i);
      if ("opaqueAt" in r) return r;
      out.push(r.ok);
    }
    return { ok: out };
  }
  if (v.t === "obj") {
    const out: Record<string, unknown> = {};
    for (const m of v.members) {
      if (m.key === null || m.shorthand) return { opaqueAt: m.line };
      if (Object.hasOwn(out, m.key)) return { opaqueAt: m.line };
      const r = plain(m.value);
      if ("opaqueAt" in r) return r;
      out[m.key] = r.ok;
    }
    return { ok: out };
  }
  return { opaqueAt: v.line };
}

/** Read every door descriptor call in one source file. */
export function readDoorDescriptors(text: string, file: string): DoorDescriptorRead {
  const doors: DoorSite[] = [];
  const errors: DoorDescriptorError[] = [];
  if (!mayHoldDoorDescriptor(text)) return { doors, errors };
  const toks = lexTs(text);
  if (toks === null) {
    errors.push({ file, line: 1, symbol: "", slug: "descriptor-unreadable", message: "the file does not lex whole (an unterminated string, template or comment), so its door descriptors cannot be read" });
    return { doors, errors };
  }
  for (const call of findDescriptorCalls(toks, CALLEES)) {
    const at = `${call.callee} at line ${call.line}`;
    const arg = call.args[0];
    if (call.args.length !== 1 || arg === undefined || arg.t !== "obj") {
      errors.push({ file, line: call.line, symbol: call.symbol, slug: "descriptor-unreadable", message: `${at}: pass exactly one object literal` });
      continue;
    }
    const value = plain(arg);
    if ("opaqueAt" in value) {
      errors.push({ file, line: call.line, symbol: call.symbol, slug: "descriptor-unreadable", message: `${at}: line ${value.opaqueAt} holds a spread, computed, shorthand, duplicate or non-literal value, which cannot be read statically` });
      continue;
    }
    const fields = validateDoorFields(value.ok as Record<string, unknown>);
    if ("reason" in fields) {
      errors.push({ file, line: call.line, symbol: call.symbol, slug: fields.slug as DoorDescriptorError["slug"], message: `${at}: ${fields.reason}` });
      continue;
    }
    doors.push({ ...fields, file, line: call.line, symbol: call.symbol, source: "descriptor" });
  }
  return { doors, errors };
}
