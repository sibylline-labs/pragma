/**
 * Static reader for expressions that name an SRN: string literals, the SRN helper functions
 * (`cronResSrn("tick")`), and members of `defineObject` / `defineEnvelope` descriptors
 * (`Obj.srn("state")`, `Obj.id`, `Env.id`). Nothing is evaluated: an argument that is not a
 * string literal leaves the expression unresolved. Zero I/O.
 */

import {
  configSrn,
  cronResSrn,
  doorSrn,
  flagSrn,
  isSrnKind,
  isValidSrn,
  objSrn,
  OPAQUE_HTTP_RAW_SRN,
  parseSrn,
  queueResSrn,
  resSrn,
  secretSrn,
  svcSrn,
  wireSrn,
} from "../../contracts/index";
import type { StaticExpr } from "./expr-eval";
import type { WorkspaceTypeIndex } from "./type-index";

/** Each helper with the number of arguments it cannot do without. */
const SRN_HELPERS = new Map<string, readonly [required: number, format: (...parts: string[]) => string]>([
  ["svcSrn", [1, svcSrn]], ["doorSrn", [2, doorSrn]], ["resSrn", [2, resSrn]],
  ["queueResSrn", [1, queueResSrn]], ["cronResSrn", [1, cronResSrn]],
  ["objSrn", [2, objSrn]], ["wireSrn", [2, wireSrn]],
  ["secretSrn", [2, secretSrn]], ["flagSrn", [2, flagSrn]], ["configSrn", [2, configSrn]],
]);
const BARE_DOOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const lastSegment = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

export const strVal = (e: StaticExpr | undefined): string | undefined => (e?.t === "str" ? e.v : undefined);

/** A string literal as written, or the SRN a helper call or `OPAQUE_HTTP_RAW_SRN` stands for. */
export function srnVal(e: StaticExpr | undefined): string | undefined {
  if (e?.t === "ident") return lastSegment(e.name) === "OPAQUE_HTTP_RAW_SRN" ? OPAQUE_HTTP_RAW_SRN : undefined;
  if (e?.t !== "call") return strVal(e);
  const [required, format] = SRN_HELPERS.get(lastSegment(e.callee)) ?? [];
  const parts = e.args.flatMap((a) => (a.t === "str" ? [a.v] : []));
  if (required === undefined || !format || parts.length < required || parts.length !== e.args.length) return undefined;
  const srn = format(...parts);
  return isValidSrn(srn) ? srn : undefined;
}

/** The bare service slug of a state owner, which may be written as the slug or as `srn:svc:<slug>`. */
export function ownerSlug(owner: string): string {
  const parsed = parseSrn(owner);
  return parsed?.kind === "svc" ? parsed.service : owner;
}

/** A `door` field: a full `srn:door:` SRN, or a bare name inside `service`. */
export function doorSrnOf(e: StaticExpr | undefined, service: string): string | null {
  const raw = srnVal(e);
  if (!raw) return null;
  const door = isSrnKind(raw, "door") ? raw : BARE_DOOR_RE.test(raw) ? doorSrn(service, raw) : null;
  return door && isSrnKind(door, "door") ? door : null;
}

function symbolSrn(name: string, kind: "obj" | "wire", file: string, idx: WorkspaceTypeIndex): string | undefined {
  const res = idx.resolveSymbol(file, name);
  return res.ok && res.entry.kind === kind ? res.entry.srn : undefined;
}

/** The SRN of one state of the object `id` names, keeping its version. */
export function objStateSrn(id: string, state: string): string | undefined {
  const parsed = parseSrn(id);
  if (parsed?.kind !== "obj" || state === "") return undefined;
  const srn = objSrn(parsed.owner, parsed.name, state, parsed.version);
  return isValidSrn(srn) ? srn : undefined;
}

function stateSrn(objName: string, state: string, file: string, idx: WorkspaceTypeIndex): string | undefined {
  const id = symbolSrn(objName, "obj", file, idx);
  return id ? objStateSrn(id, state) : undefined;
}

/**
 * Resolve a string SRN, `@pragma:obj` symbol, `ObjConst.srn("<state>")`, `ObjConst.id`, or
 * `ObjConst.<state>` / `ObjConst.states.<state>` ref.
 */
export function resolveObjOrStr(e: StaticExpr | undefined, file: string, idx: WorkspaceTypeIndex): string | undefined {
  const literal = srnVal(e);
  if (literal !== undefined) return literal;
  if (e?.t === "call") {
    const state = strVal(e.args[0]);
    return e.callee.endsWith(".srn") && state !== undefined ? stateSrn(e.callee.slice(0, -".srn".length), state, file, idx) : undefined;
  }
  if (e?.t !== "ident") return undefined;
  const direct = symbolSrn(e.name, "obj", file, idx);
  if (direct) return direct;
  const parts = e.name.split(".");
  const isStatesRef = parts.length === 3 && parts[1] === "states";
  if (parts.at(-1) === "id" && !isStatesRef) return symbolSrn(parts.slice(0, -1).join("."), "obj", file, idx);
  return parts.length === 2 || isStatesRef ? stateSrn(parts[0]!, parts.at(-1)!, file, idx) : undefined;
}

/** Resolve a wire-envelope string SRN, a `@pragma:wire` / `defineEnvelope` symbol, or its `.id`. */
export function resolveWireOrStr(e: StaticExpr | undefined, file: string, idx: WorkspaceTypeIndex): string | undefined {
  const literal = srnVal(e);
  if (literal !== undefined) return literal;
  if (e?.t !== "ident") return undefined;
  return symbolSrn(e.name, "wire", file, idx) ?? (e.name.endsWith(".id") ? symbolSrn(e.name.slice(0, -".id".length), "wire", file, idx) : undefined);
}

/** Resolve a curried client's envelope type argument: `typeof Env`, a quoted wire SRN, `EnvelopeOf` or a wire type. */
export function resolveWireTypeArg(typeArg: string | undefined, file: string, idx: WorkspaceTypeIndex): string | undefined {
  const [, name, literal, type] =
    /^(?:(?:[\w$.]*EnvelopeOf<)?typeof ([\w$.]+)(?:,.*)?|"([^"]+)"|([\w$.]+)(?:<.*>)?)$/.exec(typeArg ?? "") ?? [];
  if (name) return symbolSrn(name, "wire", file, idx);
  if (literal) return isSrnKind(literal, "wire") ? literal : undefined;
  const res = type ? idx.resolveSymbol(file, type, "type") : undefined;
  return res?.ok && res.entry.kind === "wire" ? res.entry.srn : undefined;
}

export function readSrnList(e: StaticExpr | undefined, file: string, idx: WorkspaceTypeIndex): string[] | undefined {
  if (!e) return undefined;
  if (e.t === "arr") {
    return e.items.flatMap((item) => {
      const v = resolveObjOrStr(item, file, idx);
      return v ? [v] : [];
    });
  }
  const one = resolveObjOrStr(e, file, idx);
  if (one !== undefined) return [one];
  return e.t === "ident" ? [] : undefined;
}
