/**
 * Validates one door's fields from a plain record: the YAML body of `@pragma:entry` or the
 * object literal of a `defineEntrypoint` descriptor. Vocabulary and shape only; whether `auth`
 * is present, justified or verified is the gates' job. Pure (zero I/O).
 */

import type { EntrySlug } from "../../contracts/errors";
import { isSrn, normalizeServiceSrn } from "../../contracts/srn";
import { AUTH_KINDS, EXPOSURES, IMPACT_FLOORS, PRINCIPALS, type DoorAuth, type DoorFields } from "./types";

export const DOOR_KEYS = ["door", "exposure", "auth", "principals", "impact_floor", "calls"] as const;
const AUTH_KEYS = ["kind", "gate", "verified_by", "because"] as const;
export const DOOR_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export interface FieldProblem {
  readonly reason: string;
  readonly slug: EntrySlug;
}

const kindOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const bad = (reason: string, slug: EntrySlug = "entry-block-malformed"): FieldProblem => ({ reason, slug });
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function oneOf<T extends string>(v: unknown, key: string, vocab: readonly T[]): T | FieldProblem {
  if (typeof v !== "string") return bad(`\`${key}\` must be a string, got ${kindOf(v)}`);
  return (vocab as readonly string[]).includes(v) ? (v as T) : bad(`\`${key}\` ${JSON.stringify(v)} is not one of ${vocab.join(", ")}`, "entry-vocab-unknown");
}

/** A target or verifier: a bare service name or any SRN. */
function target(v: unknown, key: string): string | FieldProblem {
  if (typeof v !== "string" || v.trim() === "") return bad(`\`${key}\` must be a non-empty string`);
  if (v.startsWith("srn:")) return isSrn(v) ? v : bad(`\`${key}\` is not a valid SRN: ${v}`, "entry-srn-invalid");
  return normalizeServiceSrn(v) ?? bad(`\`${key}\` is not a service name or SRN: ${v}`, "entry-srn-invalid");
}

function auth(raw: unknown): DoorAuth[] | FieldProblem {
  if (!Array.isArray(raw) || raw.length === 0) return bad("`auth` must be a non-empty list of { kind, gate?, verified_by?, because? }");
  const out: DoorAuth[] = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    if (!isRecord(a)) return bad(`\`auth[${i}]\` must be a mapping, got ${kindOf(a)}`);
    const extra = Object.keys(a).filter((k) => !(AUTH_KEYS as readonly string[]).includes(k));
    if (extra.length > 0) return bad(`unknown key(s) in auth[${i}]: ${extra.join(", ")} (allowed: ${AUTH_KEYS.join(", ")})`);
    const kind = oneOf(a.kind, `auth[${i}].kind`, AUTH_KINDS);
    if (typeof kind !== "string") return kind;
    let gate: string | undefined;
    if (a.gate !== undefined && a.gate !== null) {
      if (typeof a.gate !== "string" || !isSrn(a.gate)) return bad(`\`auth[${i}].gate\` must be an SRN`, "entry-srn-invalid");
      gate = a.gate;
    }
    let verified: string | undefined;
    if (a.verified_by !== undefined && a.verified_by !== null) {
      const v = typeof a.verified_by === "string" ? normalizeServiceSrn(a.verified_by) : null;
      if (v === null) return bad(`\`auth[${i}].verified_by\` must name a service (a name or srn:service:<name>)`, "entry-srn-invalid");
      verified = v;
    }
    let because: string | undefined;
    if (a.because !== undefined && a.because !== null) {
      if (typeof a.because !== "string") return bad(`\`auth[${i}].because\` must be a string`);
      because = a.because;
    }
    out.push({ kind, ...(gate ? { gate } : {}), ...(verified ? { verified_by: verified } : {}), ...(because !== undefined ? { because } : {}) });
  }
  return out;
}

export function validateDoorFields(parsed: Record<string, unknown>): DoorFields | FieldProblem {
  const extra = Object.keys(parsed).filter((k) => !(DOOR_KEYS as readonly string[]).includes(k));
  if (extra.length > 0) return bad(`unknown key(s) in entry block: ${extra.join(", ")} (allowed: ${DOOR_KEYS.join(", ")})`);
  const door = parsed.door;
  if (typeof door !== "string" || !DOOR_NAME_RE.test(door)) {
    return bad("`door` is required: a name matching /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/");
  }
  const out: { -readonly [K in keyof DoorFields]: DoorFields[K] } = { door };
  if (parsed.exposure !== undefined && parsed.exposure !== null) {
    const e = oneOf(parsed.exposure, "exposure", EXPOSURES);
    if (typeof e !== "string") return e;
    out.exposure = e;
  }
  if (parsed.auth !== undefined && parsed.auth !== null) {
    const a = auth(parsed.auth);
    if (!Array.isArray(a)) return a;
    out.auth = a;
  }
  if (parsed.principals !== undefined && parsed.principals !== null) {
    const raw = Array.isArray(parsed.principals) ? parsed.principals : [parsed.principals];
    if (raw.length === 0) return bad("`principals` must be non-empty");
    const ps: (typeof PRINCIPALS)[number][] = [];
    for (let i = 0; i < raw.length; i++) {
      const p = oneOf(raw[i], `principals[${i}]`, PRINCIPALS);
      if (typeof p !== "string") return p;
      if (!ps.includes(p)) ps.push(p);
    }
    out.principals = ps;
  }
  if (parsed.impact_floor !== undefined && parsed.impact_floor !== null) {
    const f = oneOf(parsed.impact_floor, "impact_floor", IMPACT_FLOORS);
    if (typeof f !== "string") return f;
    out.impact_floor = f;
  }
  if (parsed.calls !== undefined && parsed.calls !== null) {
    const raw = Array.isArray(parsed.calls) ? parsed.calls : [parsed.calls];
    const calls: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      const t = target(raw[i], `calls[${i}]`);
      if (typeof t !== "string") return t;
      if (!calls.includes(t)) calls.push(t);
    }
    out.calls = calls;
  }
  return out;
}
