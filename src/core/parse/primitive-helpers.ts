/**
 * Static parsing helpers for pragma 1.0.0-alpha1 primitive fields (`anchor`,
 * `states`, `order`, `refusals`, and `calls` boundary signatures).
 * Zero I/O.
 */

import {
  cronResSrn,
  isValidSrn,
  queueResSrn,
  V1_KNOWN_VIAS,
  type TrustAnchorExpr,
  type V1EnvelopeRefusal,
  type V1Finding,
  type V1KnownVia,
  type V1ObjectStateDef,
} from "../../contracts/index";
import { objMember, type PrimitiveCallSite, type StaticExpr } from "./expr-eval";
import { expandList, expandMembers, readByName, readHandlerMap, readSrnField, unread, type ReadSite } from "./by-name";
import type { ParsedDoorMint } from "./ir";
import { ownerSlug, resolveObjOrStr, srnVal, strVal } from "./srn-expr";
import type { WorkspaceTypeIndex } from "./type-index";

export { resolveObjOrStr, resolveWireOrStr, strVal } from "./srn-expr";

const KNOWN_VIA_SET = new Set<string>(V1_KNOWN_VIAS);

export function parseKnownVia(e: StaticExpr | undefined): V1KnownVia | undefined {
  const v = strVal(e);
  return v && KNOWN_VIA_SET.has(v) ? (v as V1KnownVia) : undefined;
}

export function normalizeQueueTarget(raw: string): string {
  return raw.startsWith("srn:") ? raw : queueResSrn(raw);
}

export function normalizeCronTarget(raw: string): string {
  return raw.startsWith("srn:") ? raw : cronResSrn(raw);
}

export function parseRefusals(e: StaticExpr | undefined): V1EnvelopeRefusal[] | undefined {
  if (!e || e.t !== "arr") return undefined;
  const out: V1EnvelopeRefusal[] = [];
  for (const item of e.items) {
    if (item.t === "str" && item.v.trim()) {
      out.push({ code: item.v.trim() });
    } else if (item.t === "obj") {
      const code = strVal(objMember(item, "code"));
      if (!code || !code.trim()) continue;
      const ret = objMember(item, "retryable");
      out.push({ code: code.trim(), ...(ret?.t === "bool" ? { retryable: ret.v } : {}) });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function parseAnchorExpr(e: StaticExpr | undefined): TrustAnchorExpr | null {
  if (!e || e.t === "null") return null;
  const bare = srnVal(e);
  if (bare !== undefined) return isValidSrn(bare) ? { srn: bare } : null;
  if (e.t !== "obj") return null;

  const allOfExpr = objMember(e, "allOf");
  if (allOfExpr?.t === "arr") {
    const items = allOfExpr.items.map(parseAnchorExpr).filter((x): x is TrustAnchorExpr => x !== null);
    return items.length > 0 ? { allOf: items } : null;
  }
  const anyOfExpr = objMember(e, "anyOf");
  if (anyOfExpr?.t === "arr") {
    const items = anyOfExpr.items.map(parseAnchorExpr).filter((x): x is TrustAnchorExpr => x !== null);
    return items.length > 0 ? { anyOf: items } : null;
  }
  const srn = srnVal(objMember(e, "srn"));
  if (!srn) return null;
  const probe = strVal(objMember(e, "probe"));
  const obsExpr = objMember(e, "observed");
  const observed = obsExpr?.t === "bool" ? obsExpr.v : undefined;
  const env = strVal(objMember(e, "env"));
  return { srn, ...(probe ? { probe } : {}), ...(observed !== undefined ? { observed } : {}), ...(env ? { env } : {}) };
}

export function parseStates(e: StaticExpr | undefined, defaultOwner: string): Record<string, V1ObjectStateDef> {
  const out: Record<string, V1ObjectStateDef> = {};
  if (!e) return out;
  if (e.t === "arr") {
    for (const item of e.items) {
      if (item.t === "str") {
        out[item.v] = item.v === "entry" || item.v === "raw" ? { kind: "entry" } : { kind: "minted", owner: defaultOwner };
      }
    }
    return out;
  }
  if (e.t !== "obj") return out;
  for (const m of e.members) {
    if (!m.key) continue;
    if (m.value.t === "str") {
      out[m.key] = m.value.v === "entry" ? { kind: "entry" } : { kind: "minted", owner: defaultOwner };
    } else if (m.value.t === "obj") {
      const kindStr = strVal(objMember(m.value, "kind"));
      const mintedOwner = srnVal(objMember(m.value, "minted"));
      const kind: "entry" | "minted" = kindStr === "entry" && !mintedOwner ? "entry" : "minted";
      const owner = srnVal(objMember(m.value, "owner")) ?? mintedOwner ?? (kind === "minted" ? defaultOwner : undefined);
      const ind = objMember(m.value, "independent");
      const term = objMember(m.value, "terminal");
      out[m.key] = {
        kind, ...(owner ? { owner: ownerSlug(owner) } : {}),
        ...(ind?.t === "bool" && ind.v ? { independent: true } : {}),
        ...(term?.t === "bool" && term.v ? { terminal: true } : {}),
      };
    }
  }
  return out;
}

export function parseOrder(e: StaticExpr | undefined): [string, string][] | undefined {
  if (!e) return undefined;
  if (e.t === "arr") {
    const pairs: [string, string][] = [];
    if (e.items.every((x) => x.t === "str")) {
      for (let i = 0; i + 1 < e.items.length; i++) {
        pairs.push([(e.items[i] as { v: string }).v, (e.items[i + 1] as { v: string }).v]);
      }
      return pairs.length > 0 ? pairs : undefined;
    }
    for (const item of e.items) {
      if (item.t === "arr" && item.items.length === 2 && item.items[0]?.t === "str" && item.items[1]?.t === "str") {
        pairs.push([item.items[0].v, item.items[1].v]);
      }
    }
    return pairs.length > 0 ? pairs : undefined;
  }
  if (e.t === "obj") {
    const ranks = e.members.flatMap((m) => (m.key && m.value.t === "num" ? [[m.key, m.value.v] as const] : []));
    const pairs: [string, string][] = [];
    for (const [a, ra] of ranks) for (const [b, rb] of ranks) if (ra < rb) pairs.push([a, b]);
    return pairs.length > 0 ? pairs : undefined;
  }
  return undefined;
}

export function parseDoorMints(mintsExpr: StaticExpr | undefined, site: ReadSite): ParsedDoorMint[] | undefined {
  if (!mintsExpr) return undefined;
  const out: ParsedDoorMint[] = [];
  for (const { expr: item, file } of expandList(mintsExpr, site)) {
    if (item.t !== "obj") {
      const to = resolveObjOrStr(item, file, site.idx);
      if (to) out.push({ to });
    } else {
      const to = resolveObjOrStr(objMember(item, "to"), file, site.idx);
      if (!to) continue;
      const mFrom = readSrnField(objMember(item, "from"), { ...site, file });
      const anchor = objMember(item, "anchor") !== undefined ? parseAnchorExpr(objMember(item, "anchor")) : undefined;
      const env = strVal(objMember(item, "env"));
      out.push({ to, ...(mFrom ? { from: mFrom } : {}), ...(anchor !== undefined ? { anchor } : {}), ...(env ? { env } : {}) });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function checkBoundaryType(
  idx: WorkspaceTypeIndex,
  findings: V1Finding[],
  at: { readonly file: string; readonly line: number; readonly symbol: string },
  typeText: string | null,
  objSet: Set<string>,
  copy: {
    readonly missing: readonly [string, string];
    readonly untyped: (u: string) => readonly [string, string];
    readonly unresolved: (name: string, detail: string) => readonly [string, string];
  },
): ReturnType<WorkspaceTypeIndex["resolveBoundaryType"]> | undefined {
  const emit = (slug: "boundary-type-missing" | "obj-type-unresolvable", [message, fix]: readonly [string, string]) =>
    findings.push({ gate: "G-Boundary", slug, tier: "error", ...at, message, fix });
  if (!typeText) { emit("boundary-type-missing", copy.missing); return undefined; }
  const res = idx.resolveBoundaryType(at.file, typeText);
  res.objects.forEach((o) => objSet.add(o));
  for (const u of res.untyped) emit("boundary-type-missing", copy.untyped(u));
  for (const ur of res.unresolved) emit("obj-type-unresolvable", copy.unresolved(ur.name, ur.detail));
  return res;
}

export function extractBoundaryMethods(
  call: PrimitiveCallSite,
  methodsObj: StaticExpr | undefined,
  file: string,
  idx: WorkspaceTypeIndex,
  authoredEnvelope: string | undefined,
  findings: V1Finding[],
): { readonly inObjs: string[]; readonly outObjs: string[]; readonly derivedEnv?: string } {
  const inSet = new Set<string>();
  const outSet = new Set<string>();
  const envSet = new Set<string>();
  const symbol = call.symbol || call.callee;
  const map = readHandlerMap(methodsObj, file, call.line, symbol, idx, findings);
  const targetObj = map.expr;
  if (targetObj?.t !== "obj") return { inObjs: [], outObjs: [] };

  for (const m of expandMembers(targetObj, map.file, symbol, idx, findings)) {
    const member = readByName(m.value, m.file, m.line, symbol, idx, findings);
    const fn = member.expr;
    const sym = call.symbol ? `${call.symbol}.${m.key}` : m.key;
    if (fn?.t === "call" || fn?.t === "opaque") {
      unread(
        { file: m.file, line: m.line, symbol: sym, findings },
        `Cannot read handler '${m.key}' statically, so it was not checked`,
        "Write the handler in place, or pass a named function",
      );
      continue;
    }
    if (fn?.t !== "fn") continue;
    const at = member.file;
    for (const p of fn.params) {
      checkBoundaryType(idx, findings, { file: at, line: p.line, symbol: `${sym}(${p.name})` }, p.typeText, inSet, {
        missing: [`Boundary method parameter '${p.name}' on ${sym} is untyped (inferred)`, `Annotate '${p.name}' with an explicit @pragma:obj type`],
        untyped: (u) => [`Boundary method parameter '${p.name}' uses untyped boundary type '${u}'`, `Replace '${u}' with a named @pragma:obj type`],
        unresolved: (name, detail) => [`Cannot resolve boundary parameter type '${name}': ${detail}`, `Annotate '${name}' with /** @pragma:obj srn:obj:<owner>/<Name> */ and export it cleanly`],
      });
    }
    checkBoundaryType(idx, findings, { file: at, line: fn.line, symbol: sym }, fn.returnType, outSet, {
      missing: [`Boundary method '${sym}' is missing an explicit return type annotation`, "Declare an explicit Promise<Envelope<Obj>> or Effect.Effect<Envelope<Obj>, E> return type"],
      untyped: (u) => [`Boundary method '${sym}' returns untyped boundary type '${u}'`, `Replace '${u}' with a named @pragma:obj / @pragma:wire return type`],
      unresolved: (name, detail) => [`Cannot resolve boundary return type '${name}': ${detail}`, `Annotate '${name}' with /** @pragma:obj ... */ or /** @pragma:wire ... */`],
    })?.envelopes.forEach((ev) => envSet.add(ev));
  }

  if (envSet.size > 1) {
    findings.push({
      gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error",
      file, line: call.line, symbol: call.symbol || call.callee,
      message: `Boundary methods disagree on return envelopes: ${[...envSet].sort().join(", ")}`,
      fix: "Use one uniform @pragma:wire return envelope across methods on this boundary",
    });
  } else if (authoredEnvelope && envSet.size === 1 && !envSet.has(authoredEnvelope)) {
    findings.push({
      gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error",
      file, line: call.line, symbol: call.symbol || call.callee,
      message: `Boundary declares envelope '${authoredEnvelope}' but method returns use '${[...envSet][0]}'`,
      fix: `Align method return types with '${authoredEnvelope}' or omit the redundant envelope field`,
    });
  }
  return { inObjs: [...inSet], outObjs: [...outSet], ...(envSet.size === 1 ? { derivedEnv: [...envSet][0] } : {}) };
}
