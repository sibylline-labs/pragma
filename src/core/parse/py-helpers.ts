/**
 * Pure static helpers for Python pragma 1.0.0-alpha1 primitive extraction:
 * boundary signature validation, decorator-stack reading, and door/client builders.
 * Zero I/O, zero `mypy`.
 */

import {
  doorSrn,
  isSrnKind,
  svcSrn,
  type V1DoorExposure,
  type V1Finding,
  type V1ImpactFloor,
} from "../../contracts/index";
import { expandList, readSrnField, type ReadSite } from "./by-name";
import { objMember, type StaticExpr } from "./expr-eval";
import type { ParsedClientDecl, ParsedDoorDecl, ParsedDoorMint } from "./ir";
import { parseOpenReason } from "./open-reason";
import {
  normalizeCronTarget,
  normalizeQueueTarget,
  parseAnchorExpr,
  parseKnownVia,
  resolveObjOrStr,
  resolveWireOrStr,
  strVal,
} from "./primitive-helpers";
import { PyCursor, readPyCallConfig, type PyDefSignature } from "./py-expr";
import type { PyTok } from "./py-lex";
import type { SourceFileInput, WorkspaceTypeIndex } from "./type-index";

const EXPOSURES = new Set<V1DoorExposure>(["public", "webhook", "binding", "queue", "cron"]);
const IMPACT_FLOORS = new Set<V1ImpactFloor>(["U0", "U1", "U2", "U3"]);
const INFRA_PARAM_TYPES = new Set(["BackgroundTasks", "fastapi.BackgroundTasks", "starlette.background.BackgroundTasks"]);

export interface PyDecorator {
  readonly name: string;
  readonly line: number;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly config: StaticExpr;
}

export function readDecoratorStack(toks: readonly PyTok[], start: number): { readonly decorators: PyDecorator[]; readonly next: number } {
  const decorators: PyDecorator[] = [];
  let i = start;
  while (i < toks.length) {
    while (i < toks.length && toks[i]!.kind === "newline") i++;
    if (toks[i]?.kind !== "punct" || toks[i]!.value !== "@") break;
    const decStart = i;
    const line = toks[i]!.line;
    i++;
    const parts: string[] = [];
    while (i < toks.length && toks[i]!.kind === "ident") {
      parts.push(toks[i]!.value);
      if (toks[i + 1]?.value === ".") i += 2;
      else { i++; break; }
    }
    const name = parts.at(-1) ?? "";
    let config: StaticExpr = { t: "obj", members: [], line };
    if (toks[i]?.value === "(") {
      const c = new PyCursor(toks, i);
      config = readPyCallConfig(c).config;
      i = c.pos;
    }
    decorators.push({ name, line, startIdx: decStart, endIdx: i, config });
    while (i < toks.length && toks[i]!.kind !== "newline") i++;
  }
  while (i < toks.length && toks[i]!.kind === "newline") i++;
  return { decorators, next: i };
}

export function validatePySig(
  sig: PyDefSignature,
  sym: string,
  file: string,
  idx: WorkspaceTypeIndex,
  requireReturn: boolean,
  findings: V1Finding[],
): { readonly inObjs: string[]; readonly outObjs: string[]; readonly envs: string[] } {
  const inSet = new Set<string>();
  const outSet = new Set<string>();
  const envSet = new Set<string>();

  for (const p of sig.params) {
    if (!p.typeText) {
      findings.push({
        gate: "G-Boundary", slug: "boundary-type-missing", tier: "error", file, line: p.line, symbol: `${sym}(${p.name})`,
        message: `Boundary parameter '${p.name}' on ${sym} is untyped`,
        fix: `Annotate '${p.name}' with an explicit # @pragma:obj type`,
      });
      continue;
    }
    if (INFRA_PARAM_TYPES.has(p.typeText)) continue;
    const res = idx.resolveBoundaryType(file, p.typeText);
    res.objects.forEach((o) => inSet.add(o));
    for (const u of res.untyped) {
      findings.push({
        gate: "G-Boundary", slug: "boundary-type-missing", tier: "error", file, line: p.line, symbol: `${sym}(${p.name})`,
        message: `Boundary parameter '${p.name}' uses untyped boundary type '${u}'`,
        fix: `Replace '${u}' with a registered # @pragma:obj type`,
      });
    }
    for (const ur of res.unresolved) {
      findings.push({
        gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "error", file, line: p.line, symbol: `${sym}(${p.name})`,
        message: `Cannot resolve boundary parameter type '${ur.name}': ${ur.detail}`,
        fix: `Annotate '${ur.name}' with # @pragma:obj srn:obj:<owner>/<Name> and import it cleanly`,
      });
    }
    if (p.name.startsWith("*") && res.objects.length === 0 && res.untyped.length === 0 && res.unresolved.length === 0) {
      findings.push({
        gate: "G-Boundary", slug: "boundary-type-missing", tier: "error", file, line: p.line, symbol: `${sym}(${p.name})`,
        message: `Variadic boundary parameter '${p.name}' on ${sym} is untyped`,
        fix: "Replace *args/**kwargs with explicit @pragma:obj typed parameters",
      });
    }
  }

  if (!sig.returnType) {
    if (requireReturn) {
      findings.push({
        gate: "G-Boundary", slug: "boundary-type-missing", tier: "error", file, line: sig.line, symbol: sym,
        message: `Boundary function '${sym}' is missing an explicit return type annotation`,
        fix: "Add an explicit `-> WireEnvelope[Obj]` (or `-> None` for void/queue doors) return annotation",
      });
    }
  } else {
    const res = idx.resolveBoundaryType(file, sig.returnType);
    res.objects.forEach((o) => outSet.add(o));
    res.envelopes.forEach((ev) => envSet.add(ev));
    for (const u of res.untyped) {
      findings.push({
        gate: "G-Boundary", slug: "boundary-type-missing", tier: "error", file, line: sig.line, symbol: sym,
        message: `Boundary function '${sym}' returns untyped boundary type '${u}'`,
        fix: `Replace '${u}' with a registered # @pragma:obj / # @pragma:wire return type`,
      });
    }
    for (const ur of res.unresolved) {
      findings.push({
        gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "error", file, line: sig.line, symbol: sym,
        message: `Cannot resolve boundary return type '${ur.name}': ${ur.detail}`,
        fix: `Annotate '${ur.name}' with # @pragma:obj ... or # @pragma:wire ...`,
      });
    }
  }
  return { inObjs: [...inSet], outObjs: [...outSet], envs: [...envSet] };
}

function checkEnvelopes(
  envs: ReadonlySet<string>,
  authoredEnv: string | undefined,
  file: string,
  line: number,
  symbol: string,
  findings: V1Finding[],
): string | undefined {
  if (envs.size > 1) {
    findings.push({
      gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error", file, line, symbol,
      message: `Boundary methods disagree on return envelopes: ${[...envs].sort().join(", ")}`,
      fix: "Use one uniform # @pragma:wire return envelope across methods on this boundary",
    });
  } else if (authoredEnv && envs.size === 1 && !envs.has(authoredEnv)) {
    findings.push({
      gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error", file, line, symbol,
      message: `Boundary declares envelope '${authoredEnv}' but return annotations use '${[...envs][0]}'`,
      fix: `Align return annotations with '${authoredEnv}' or omit the redundant envelope argument`,
    });
  }
  return authoredEnv ?? (envs.size === 1 ? [...envs][0] : undefined);
}

function parseDoorMints(mintsExpr: StaticExpr | undefined, site: ReadSite): ParsedDoorMint[] | undefined {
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

export function buildPyDoorDecl(
  file: SourceFileInput,
  idx: WorkspaceTypeIndex,
  prim: string,
  cfg: StaticExpr,
  line: number,
  sym: string,
  sigs: readonly PyDefSignature[],
  findings: V1Finding[],
  at: (key: string) => string = () => file.path,
): ParsedDoorDecl | null {
  const site: ReadSite = { file: file.path, line, symbol: sym || prim, idx, findings };
  const rawDoor = strVal(objMember(cfg, "door"));
  const door = rawDoor
    ? (isSrnKind(rawDoor, "door") ? rawDoor : /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(rawDoor) ? doorSrn(file.service, rawDoor) : null)
    : null;
  if (!door || !isSrnKind(door, "door")) return null;
  const isQueuePrim = prim === "queue_door" || prim === "@queue_door";
  const expRaw = strVal(objMember(cfg, "exposure"));
  const authoredExposure = expRaw && EXPOSURES.has(expRaw as V1DoorExposure) ? (expRaw as V1DoorExposure) : isQueuePrim ? "queue" : undefined;
  const authoredVia = parseKnownVia(objMember(cfg, "via")) ?? (isQueuePrim ? "queue:pull" : undefined);
  const fromRaw = strVal(objMember(cfg, "from")) ?? strVal(objMember(cfg, "queue")) ?? strVal(objMember(cfg, "cron"));
  const from = fromRaw
    ? (isQueuePrim || authoredVia === "queue:pull"
      ? normalizeQueueTarget(fromRaw)
      : authoredExposure === "cron" || authoredVia === "cron"
        ? normalizeCronTarget(fromRaw)
        : fromRaw)
    : undefined;
  const authoredEnv = resolveWireOrStr(objMember(cfg, "envelope"), at("envelope"), idx);
  const srnList = (key: string) => readSrnField(objMember(cfg, key), { ...site, file: at(key), symbol: sym || door });
  const explicitAccepts = srnList("accepts") ?? [];
  const explicitReturns = srnList("returns");
  const inSet = new Set<string>(explicitAccepts);
  const outSet = new Set<string>(explicitReturns ?? []);
  const envSet = new Set<string>();
  for (const sig of sigs) {
    const r = validatePySig(sig, sig.name, file.path, idx, explicitReturns === undefined, findings);
    r.inObjs.forEach((o) => inSet.add(o));
    r.outObjs.forEach((o) => outSet.add(o));
    r.envs.forEach((e) => envSet.add(e));
  }
  const envSrn = checkEnvelopes(envSet, authoredEnv, file.path, line, sym || door, findings);
  const guards = srnList("guards");
  const open = parseOpenReason(cfg, { file: file.path, line, symbol: sym || door, kind: "Door" }, findings);
  const floorRaw = strVal(objMember(cfg, "impact_floor"));
  const impactFloor = floorRaw && IMPACT_FLOORS.has(floorRaw as V1ImpactFloor) ? (floorRaw as V1ImpactFloor) : undefined;
  const mints = parseDoorMints(objMember(cfg, "mints"), { ...site, file: at("mints"), symbol: sym || door });
  const returns = explicitReturns !== undefined || outSet.size > 0 ? [...outSet] : undefined;
  return {
    door, service: file.service, file: file.path, line, symbol: sym || door, primitive: prim,
    ...(authoredExposure ? { authoredExposure } : {}), ...(authoredVia ? { authoredVia } : {}), ...(from ? { from } : {}),
    accepts: [...inSet], ...(returns !== undefined ? { returns } : {}), ...(envSrn ? { envelope: envSrn } : {}),
    ...(guards !== undefined ? { guards } : {}), ...(open ? { open } : {}),
    ...(impactFloor ? { impact_floor: impactFloor } : {}), ...(mints ? { mints } : {}),
  };
}

export function buildPyClientDecl(
  file: SourceFileInput,
  idx: WorkspaceTypeIndex,
  prim: string,
  cfg: StaticExpr,
  line: number,
  sym: string,
  sigs: readonly PyDefSignature[],
  findings: V1Finding[],
  at: (key: string) => string = () => file.path,
): ParsedClientDecl | null {
  const site: ReadSite = { file: file.path, line, symbol: sym || prim, idx, findings };
  const toRaw = strVal(objMember(cfg, "to")) ?? strVal(objMember(cfg, "queue"));
  if (!toRaw) return null;
  const isQueuePrim = prim === "queue_client" || prim === "@queue_client";
  const to = isQueuePrim ? normalizeQueueTarget(toRaw) : toRaw;
  const from = strVal(objMember(cfg, "from")) ?? svcSrn(file.service);
  const authoredVia = parseKnownVia(objMember(cfg, "via")) ?? (isQueuePrim ? "queue:push" : undefined);
  const authoredEnv = resolveWireOrStr(objMember(cfg, "envelope"), at("envelope"), idx);
  const srnList = (key: string) => readSrnField(objMember(cfg, key), { ...site, file: at(key) });
  const explicitIn = srnList("in") ?? [];
  const explicitOut = srnList("out") ?? [];
  const inSet = new Set<string>(explicitIn);
  const outSet = new Set<string>(explicitOut);
  const envSet = new Set<string>();
  for (const sig of sigs) {
    const r = validatePySig(sig, sig.name, file.path, idx, explicitOut.length === 0 && !isQueuePrim, findings);
    r.inObjs.forEach((o) => inSet.add(o));
    r.outObjs.forEach((o) => outSet.add(o));
    r.envs.forEach((e) => envSet.add(e));
  }
  const envSrn = checkEnvelopes(envSet, authoredEnv, file.path, line, sym || prim, findings);
  const outList = isQueuePrim ? [] : [...outSet];
  const guards = srnList("guards");
  const open = parseOpenReason(cfg, { file: file.path, line, symbol: sym || prim, kind: "Client" }, findings);
  const pin = strVal(objMember(cfg, "pin"));
  const binding = strVal(objMember(cfg, "binding"));
  return {
    from, to, service: file.service, file: file.path, line, symbol: sym || prim, primitive: prim,
    ...(authoredVia ? { authoredVia } : {}), ...(binding ? { binding } : {}), in: [...inSet], out: outList,
    ...(envSrn ? { envelope: envSrn } : {}), ...(guards !== undefined ? { guards } : {}),
    ...(open ? { open } : {}), ...(pin ? { pin } : {}),
  };
}
