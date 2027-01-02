/**
 * Pure static extractor for pragma 1.0.0-alpha1 TypeScript primitives
 * (`defineObject`, `defineEnvelope`, `defineTransition`, `verifier`,
 * `defineDoor`, `doorRouter`, `queueDoor`, `defineClient`, `bffClient`,
 * `rpcBoundary`, `queueClient`). Zero I/O.
 */

import {
  isSrnKind,
  parseSrn,
  svcSrn,
  type V1DoorExposure,
  type V1Finding,
  type V1ImpactFloor,
} from "../../contracts/index";
import { lexTs } from "./lex";
import { findPrimitiveCalls, objMember, type StaticExpr } from "./expr-eval";
import type { ServiceInfraFacts } from "./infra";
import type {
  ParsedClientDecl,
  ParsedDoorDecl,
  ParsedDoorMint,
  ParsedEnvelopeDecl,
  ParsedObjectDecl,
  ParsedReadDecl,
  ParsedTransitionDecl,
} from "./ir";
import { parseOpenReason } from "./open-reason";
import { expandList, readConfig, readFieldValue, readSrnField, type ReadSite } from "./by-name";
import {
  extractBoundaryMethods,
  normalizeCronTarget,
  normalizeQueueTarget,
  parseAnchorExpr,
  parseKnownVia,
  parseOrder,
  parseRefusals,
  parseStates,
} from "./primitive-helpers";
import { readRouterBinding, type ParsedRouterBinding } from "./router-bindings";
import { doorSrnOf, resolveObjOrStr, resolveWireOrStr, resolveWireTypeArg, srnVal, strVal } from "./srn-expr";
import { detectRawTransports, extractTsKeyReads, unreadableSource } from "./ts-aux";
import type { SourceFileInput, WorkspaceTypeIndex } from "./type-index";

export { parseAnchorExpr } from "./primitive-helpers";

const PRIMITIVES = new Set([
  "defineObject", "defineEnvelope", "defineTransition", "verifier",
  "defineDoor", "doorRouter", "queueDoor",
  "defineClient", "bffClient", "rpcBoundary", "queueClient",
]);
const CLIENT_CALLEES = new Set(["defineClient", "bffClient", "rpcBoundary", "queueClient"]);
const EXPOSURES = new Set<V1DoorExposure>(["public", "webhook", "binding", "queue", "cron"]);
const IMPACT_FLOORS = new Set<V1ImpactFloor>(["U0", "U1", "U2", "U3"]);

/** A type parameter of a generic factory names no envelope until the factory is called. */
function isTypeParameter(source: string, name: string): boolean {
  if (!/^[\w$]+$/.test(name)) return false;
  const n = name.replace(/\$/g, "\\$");
  return new RegExp(`(?:\\b(?:function|class|type|interface)\\s+[\\w$]*\\s*<[^()=]*\\b${n}\\b|<\\s*(?:const\\s+)?${n}\\s+extends\\b)`).test(source);
}

export interface TsFileExtractResult {
  readonly objects: ParsedObjectDecl[];
  readonly envelopes: ParsedEnvelopeDecl[];
  readonly transitions: ParsedTransitionDecl[];
  readonly doors: ParsedDoorDecl[];
  readonly clients: ParsedClientDecl[];
  readonly reads: ParsedReadDecl[];
  /** Routers that name their door by constant; TypeScript only. */
  readonly routers?: readonly ParsedRouterBinding[];
  readonly findings: V1Finding[];
}

export function extractTsPrimitives(
  file: SourceFileInput,
  idx: WorkspaceTypeIndex,
  infra: ServiceInfraFacts | undefined,
): TsFileExtractResult {
  const objects: ParsedObjectDecl[] = [];
  const envelopes: ParsedEnvelopeDecl[] = [];
  const transitions: ParsedTransitionDecl[] = [];
  const doors: ParsedDoorDecl[] = [];
  const clients: ParsedClientDecl[] = [];
  const routers: ParsedRouterBinding[] = [];
  const reads = extractTsKeyReads(file);
  const findings: V1Finding[] = [];

  const toks = lexTs(file.source, file.path);
  if (!toks) return { objects, envelopes, transitions, doors, clients, reads, findings: [unreadableSource(file)] };

  const calls = findPrimitiveCalls(toks, PRIMITIVES);
  const governedRanges: [number, number][] = [];

  for (const c of calls) {
    if (CLIENT_CALLEES.has(c.callee)) governedRanges.push([c.startPos, c.endPos]);
    const site: ReadSite = { file: file.path, line: c.line, symbol: c.symbol || c.callee, idx, findings };
    const isTwoArgRouter = c.callee === "doorRouter" && c.args.length >= 2;
    const { cfg, at } = isTwoArgRouter ? { cfg: c.args[0], at: () => file.path } : readConfig(c.args[0], site);
    const srnList = (key: string) => readSrnField(objMember(cfg, key), { ...site, file: at(key) });

    if (c.callee === "defineObject") {
      const id = srnVal(objMember(cfg, "id"));
      const parsed = id ? parseSrn(id) : null;
      if (!id || !parsed || parsed.kind !== "obj") continue;
      const derivedFrom = srnList("derived_from");
      const order = parseOrder(readFieldValue(objMember(cfg, "order"), { ...site, file: at("order") }, "obj-or-arr"));
      const alias = strVal(objMember(cfg, "alias"));
      const version = strVal(objMember(cfg, "version"));
      objects.push({
        id, service: file.service, file: file.path, line: c.line, symbol: c.symbol || parsed.name,
        states: parseStates(readFieldValue(objMember(cfg, "states"), { ...site, file: at("states") }, "obj-or-arr"), parsed.owner),
        ...(order ? { order } : {}), ...(alias ? { alias } : {}),
        ...(derivedFrom && derivedFrom.length > 0 ? { derived_from: derivedFrom } : {}),
        ...(version ? { version } : {}),
      });
    } else if (c.callee === "defineEnvelope") {
      const id = srnVal(objMember(cfg, "id"));
      if (id && isSrnKind(id, "wire")) {
        const refusals = parseRefusals(readFieldValue(objMember(cfg, "refusals"), { ...site, file: at("refusals") }, "arr"));
        envelopes.push({
          id, service: file.service, file: file.path, line: c.line, symbol: c.symbol || id,
          ...(refusals ? { refusals } : {}),
        });
      }
    } else if (c.callee === "defineTransition" || c.callee === "verifier") {
      const to = resolveObjOrStr(objMember(cfg, "to"), at("to"), idx);
      if (!to) continue;
      const from = srnList("from") ?? [];
      const name = strVal(objMember(cfg, "name")) ?? (c.symbol || `transition:${to}`);
      const env = strVal(objMember(cfg, "env"));
      transitions.push({
        name, service: file.service, file: file.path, line: c.line, symbol: c.symbol || name,
        from, to, anchor: parseAnchorExpr(objMember(cfg, "anchor")),
        ...(env ? { env } : {}), primitive: c.callee,
      });
    } else if (c.callee === "defineDoor" || c.callee === "doorRouter" || c.callee === "queueDoor") {
      const router = isTwoArgRouter ? readRouterBinding(c, file, idx, findings) : null;
      if (router) routers.push(router);
      const door = doorSrnOf(objMember(cfg, "door"), file.service);
      if (!door) continue;
      const expRaw = strVal(objMember(cfg, "exposure"));
      const authoredExposure = expRaw && EXPOSURES.has(expRaw as V1DoorExposure)
        ? (expRaw as V1DoorExposure)
        : c.callee === "queueDoor" ? "queue" : undefined;
      const authoredVia = parseKnownVia(objMember(cfg, "via")) ?? (c.callee === "queueDoor" ? "queue:pull" : undefined);
      const fromRaw = srnVal(objMember(cfg, "from")) ?? srnVal(objMember(cfg, "queue")) ?? srnVal(objMember(cfg, "cron"));
      const from = fromRaw
        ? (c.callee === "queueDoor" || authoredVia === "queue:pull"
          ? normalizeQueueTarget(fromRaw)
          : authoredExposure === "cron" || authoredVia === "cron"
            ? normalizeCronTarget(fromRaw)
            : fromRaw)
        : undefined;
      const authoredEnv = resolveWireOrStr(objMember(cfg, "envelope"), at("envelope"), idx);
      const handlersKey = objMember(cfg, "handlers") ? "handlers" : "calls";
      const extracted = extractBoundaryMethods(c, objMember(cfg, handlersKey), at(handlersKey), idx, authoredEnv, findings);
      const explicitAccepts = srnList("accepts") ?? [];
      const explicitReturns = srnList("returns");
      const accepts = [...new Set([...explicitAccepts, ...extracted.inObjs])];
      const returns = explicitReturns !== undefined || extracted.outObjs.length > 0
        ? [...new Set([...(explicitReturns ?? []), ...extracted.outObjs])]
        : undefined;
      const envSrn = authoredEnv ?? extracted.derivedEnv;
      const guards = srnList("guards");
      const open = parseOpenReason(cfg, { file: file.path, line: c.line, symbol: c.symbol || door, kind: "Door" }, findings);
      const floorRaw = strVal(objMember(cfg, "impact_floor"));
      const impactFloor = floorRaw && IMPACT_FLOORS.has(floorRaw as V1ImpactFloor) ? (floorRaw as V1ImpactFloor) : undefined;
      const mintsExpr = objMember(cfg, "mints");
      let mints: ParsedDoorMint[] | undefined;
      const mintItems = mintsExpr ? expandList(mintsExpr, { ...site, file: at("mints") }) : [];
      if (mintItems.length > 0) {
        mints = [];
        for (const { expr: item, file: at } of mintItems) {
          if (item.t !== "obj") {
            const to = resolveObjOrStr(item, at, idx);
            if (to) mints.push({ to });
          } else {
            const to = resolveObjOrStr(objMember(item, "to"), at, idx);
            if (!to) continue;
            const mFrom = readSrnField(objMember(item, "from"), { ...site, file: at });
            const anchor = objMember(item, "anchor") !== undefined ? parseAnchorExpr(objMember(item, "anchor")) : undefined;
            const env = strVal(objMember(item, "env"));
            mints.push({ to, ...(mFrom ? { from: mFrom } : {}), ...(anchor !== undefined ? { anchor } : {}), ...(env ? { env } : {}) });
          }
        }
      }
      doors.push({
        door, service: file.service, file: file.path, line: c.line, symbol: c.symbol || door, primitive: c.callee,
        ...(authoredExposure ? { authoredExposure } : {}), ...(authoredVia ? { authoredVia } : {}),
        ...(from ? { from } : {}), accepts, ...(returns !== undefined ? { returns } : {}),
        ...(envSrn ? { envelope: envSrn } : {}), ...(guards !== undefined ? { guards } : {}),
        ...(open ? { open } : {}),
        ...(impactFloor ? { impact_floor: impactFloor } : {}), ...(mints && mints.length > 0 ? { mints } : {}),
      });
    } else if (CLIENT_CALLEES.has(c.callee)) {
      const toRaw = srnVal(objMember(cfg, "to")) ?? srnVal(objMember(cfg, "queue"));
      if (!toRaw) continue;
      const to = c.callee === "queueClient" ? normalizeQueueTarget(toRaw) : toRaw;
      const from = srnVal(objMember(cfg, "from")) ?? svcSrn(file.service);
      const authoredVia = parseKnownVia(objMember(cfg, "via")) ?? (c.callee === "queueClient" ? "queue:push" : undefined);
      const authoredEnv = resolveWireOrStr(objMember(cfg, "envelope"), at("envelope"), idx)
        ?? (c.curried ? resolveWireTypeArg(c.typeArgs[0], file.path, idx) : undefined);
      const extracted = extractBoundaryMethods(c, objMember(cfg, "calls"), at("calls"), idx, authoredEnv, findings);
      const explicitIn = srnList("in") ?? [];
      const explicitOut = srnList("out") ?? [];
      const inList = [...new Set([...explicitIn, ...extracted.inObjs])];
      const outList = c.callee === "queueClient" ? [] : [...new Set([...explicitOut, ...extracted.outObjs])];
      const guards = srnList("guards");
      const open = parseOpenReason(cfg, { file: file.path, line: c.line, symbol: c.symbol || c.callee, kind: "Client" }, findings);
      const pin = strVal(objMember(cfg, "pin"));
      const binding = strVal(objMember(cfg, "binding"));
      const envelope = authoredEnv ?? extracted.derivedEnv;
      const typeArg = c.curried ? c.typeArgs[0] : undefined;
      if (!envelope && typeArg && !isTypeParameter(file.source, typeArg)) {
        findings.push({
          gate: "G-Boundary", slug: "obj-type-unresolvable", tier: "warn", file: file.path, line: c.line, symbol: c.symbol || c.callee,
          message: `Cannot resolve envelope type argument '${typeArg}', so this client carries no envelope`,
          fix: "Pass `typeof <defineEnvelope constant>`, a wire type or a quoted srn:wire: SRN",
        });
      }
      clients.push({
        from, to, service: file.service, file: file.path, line: c.line, symbol: c.symbol || c.callee,
        primitive: c.callee, ...(authoredVia ? { authoredVia } : {}), ...(binding ? { binding } : {}),
        in: inList, out: outList, ...(envelope ? { envelope } : {}), ...(guards !== undefined ? { guards } : {}),
        ...(open ? { open } : {}), ...(pin ? { pin } : {}),
      });
    }
  }

  findings.push(...detectRawTransports(file, toks, governedRanges, infra));
  return { objects, envelopes, transitions, doors, clients, reads, routers, findings };
}
