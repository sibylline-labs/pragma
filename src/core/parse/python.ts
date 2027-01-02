/**
 * Pure static extractor for pragma 1.0.0-alpha1 Python primitives
 * (`define_object`, `define_envelope`, `@verifier`/`verifier`/`define_transition`,
 * `@door`/`define_door`/`door_router`/`queue_door`,
 * `@client`/`define_client`/`bff_client`/`rpc_boundary`/`queue_client`).
 * Zero I/O, zero `mypy`, zero Python runtime imports.
 */

import { baseObjectSrn, isSrnKind, parseSrn, stripSrnVersion, type V1Finding } from "../../contracts/index";
import { readFieldValue, readSrnField, type ReadSite } from "./by-name";
import { objMember } from "./expr-eval";
import type { ServiceInfraFacts } from "./infra";
import type {
  ParsedClientDecl,
  ParsedDoorDecl,
  ParsedEnvelopeDecl,
  ParsedObjectDecl,
  ParsedTransitionDecl,
} from "./ir";
import {
  parseAnchorExpr,
  parseOrder,
  parseRefusals,
  parseStates,
  resolveObjOrStr,
  strVal,
} from "./primitive-helpers";
import type { TsFileExtractResult } from "./primitives";
import { detectPyRawTransports, extractPyKeyReads } from "./py-aux";
import { computePyBlockEnd, PyCursor, readPyCallConfig, readPyDefSignature, type PyDefSignature } from "./py-expr";
import { readPyConfig, warnUnreadPyHandlers } from "./py-config";
import { buildPyClientDecl, buildPyDoorDecl, readDecoratorStack } from "./py-helpers";
import { extractPyImports } from "./py-index";
import { lexPy } from "./py-lex";
import { detectPyForeignMinted, type PyClientDeserRange } from "./py-mint";
import { unreadableSource } from "./ts-aux";
import type { SourceFileInput, WorkspaceTypeIndex } from "./type-index";

const DOOR_PRIMS = new Set(["door", "define_door", "door_router", "queue_door"]);
const CLIENT_PRIMS = new Set(["client", "define_client", "bff_client", "rpc_boundary", "queue_client"]);
const VERIFIER_PRIMS = new Set(["verifier", "define_transition"]);
const CALL_PRIMS = new Set([
  "define_object", "define_envelope", "define_transition", "verifier",
  "define_door", "door_router", "queue_door", "define_client", "bff_client", "rpc_boundary", "queue_client",
]);

interface PyClassInfo {
  readonly name: string;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly methods: PyDefSignature[];
}

/** Pure static extractor for Python pragma 1.0.0-alpha1 primitives, custody reads, and boundary/mint findings. */
export function extractPyPrimitives(
  file: SourceFileInput,
  idx: WorkspaceTypeIndex,
  infra: ServiceInfraFacts | undefined,
): TsFileExtractResult {
  const objects: ParsedObjectDecl[] = [];
  const envelopes: ParsedEnvelopeDecl[] = [];
  const transitions: ParsedTransitionDecl[] = [];
  const doors: ParsedDoorDecl[] = [];
  const clients: ParsedClientDecl[] = [];
  const findings: V1Finding[] = [];

  const lex = lexPy(file.source);
  if (!lex) return { objects, envelopes, transitions, doors, clients, reads: [], findings: [unreadableSource(file)] };
  const { toks } = lex;
  const reads = extractPyKeyReads(file, lex);
  const imports = extractPyImports(toks).imports;
  const governedRanges: [number, number][] = [];
  const clientAllowRanges: PyClientDeserRange[] = [];
  const decoratorCallIndices = new Set<number>();

  // Pass 1: Index local functions & classes for decorator and `calls=`/`handlers=` resolution.
  const funcsByName = new Map<string, PyDefSignature>();
  const classesByName = new Map<string, PyClassInfo>();
  const classRanges: { readonly start: number; readonly end: number; readonly indent: number }[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (i > 0 && toks[i - 1]!.kind !== "newline") continue;
    if (t.kind === "ident" && t.value === "class" && toks[i + 1]?.kind === "ident") {
      let colon = i + 2;
      while (colon < toks.length && toks[colon]!.value !== ":") colon++;
      if (colon < toks.length) {
        const end = computePyBlockEnd(toks, colon, t.col);
        const info: PyClassInfo = { name: toks[i + 1]!.value, startIdx: i, endIdx: end, methods: [] };
        classesByName.set(info.name, info);
        classRanges.push({ start: i, end, indent: t.col });
      }
    } else if (t.kind === "ident" && (t.value === "def" || (t.value === "async" && toks[i + 1]?.value === "def"))) {
      const parentCls = classRanges.find((r) => i > r.start && i < r.end && t.col > r.indent);
      const sig = readPyDefSignature(toks, i, Boolean(parentCls));
      if (sig) {
        if (!parentCls) funcsByName.set(sig.name, sig);
        else [...classesByName.values()].find((c) => c.startIdx === parentCls.start)?.methods.push(sig);
      }
    }
  }

  const recordClientRanges = (ranges: readonly [number, number][], outList: readonly string[]) => {
    const allowed = new Set<string>();
    for (const s of outList) {
      allowed.add(stripSrnVersion(s));
      const base = baseObjectSrn(s);
      if (base) allowed.add(base);
    }
    for (const [start, end] of ranges) {
      governedRanges.push([start, end]);
      clientAllowRanges.push({ start, end, allowedOutSrns: allowed });
    }
  };

  // Pass 2: Decorated `@door`, `@client`, `@verifier` on `def` and `class`.
  for (let i = 0; i < toks.length; i++) {
    if (toks[i]!.kind !== "punct" || toks[i]!.value !== "@") continue;
    if (i > 0 && toks[i - 1]!.kind !== "newline") continue;
    const { decorators, next } = readDecoratorStack(toks, i);
    for (const d of decorators) for (let k = d.startIdx; k < d.endIdx; k++) decoratorCallIndices.add(k);
    const target = toks[next];
    if (!target || target.kind !== "ident") { i = Math.max(i, next - 1); continue; }

    if (target.value === "def" || (target.value === "async" && toks[next + 1]?.value === "def")) {
      const inCls = classRanges.some((r) => next > r.start && next < r.end && target.col > r.indent);
      const sig = readPyDefSignature(toks, next, inCls);
      if (sig) {
        for (const dec of decorators) {
          if (!VERIFIER_PRIMS.has(dec.name) && !DOOR_PRIMS.has(dec.name) && !CLIENT_PRIMS.has(dec.name)) continue;
          const site: ReadSite = { file: file.path, line: dec.line, symbol: sig.name, idx, findings };
          const { cfg, at } = readPyConfig(dec.config, site);
          if (!cfg) continue;
          if (VERIFIER_PRIMS.has(dec.name)) {
            const retObjs = sig.returnType ? idx.resolveBoundaryType(file.path, sig.returnType).objects : [];
            const paramObjs = sig.params.flatMap((p) => (p.typeText ? idx.resolveBoundaryType(file.path, p.typeText).objects : []));
            const to = resolveObjOrStr(objMember(cfg, "to"), at("to"), idx) ?? retObjs[0];
            if (!to) continue;
            const from = readSrnField(objMember(cfg, "from"), { ...site, file: at("from") }) ?? paramObjs;
            const name = strVal(objMember(cfg, "name")) ?? sig.name;
            const env = strVal(objMember(cfg, "env"));
            transitions.push({
              name, service: file.service, file: file.path, line: dec.line, symbol: sig.name,
              from, to, anchor: parseAnchorExpr(objMember(cfg, "anchor")), ...(env ? { env } : {}), primitive: `@${dec.name}`,
            });
          } else if (DOOR_PRIMS.has(dec.name)) {
            const d = buildPyDoorDecl(file, idx, `@${dec.name}`, cfg, dec.line, sig.name, [sig], findings, at);
            if (d) doors.push(d);
          } else if (CLIENT_PRIMS.has(dec.name)) {
            const cl = buildPyClientDecl(file, idx, `@${dec.name}`, cfg, dec.line, sig.name, [sig], findings, at);
            if (cl) {
              clients.push(cl);
              recordClientRanges([[sig.bodyStart, sig.bodyEnd]], cl.out);
            }
          }
        }
      }
    } else if (target.value === "class" && toks[next + 1]?.kind === "ident") {
      const cls = classesByName.get(toks[next + 1]!.value);
      if (cls) {
        const pubMethods = cls.methods.filter((m) => !m.name.startsWith("_"));
        for (const dec of decorators) {
          if (!CLIENT_PRIMS.has(dec.name)) continue;
          const { cfg, at } = readPyConfig(dec.config, { file: file.path, line: dec.line, symbol: cls.name, idx, findings });
          if (!cfg) continue;
          const cl = buildPyClientDecl(file, idx, `@${dec.name}`, cfg, dec.line, cls.name, pubMethods, findings, at);
          if (cl) {
            clients.push(cl);
            recordClientRanges([[cls.startIdx, cls.endIdx]], cl.out);
          }
        }
      }
    }
    i = Math.max(i, next - 1);
  }

  // Pass 3: Standalone call-expression primitives.
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || !CALL_PRIMS.has(t.value) || decoratorCallIndices.has(i) || toks[i + 1]?.value !== "(") continue;
    if (toks[i - 1]?.kind === "ident" && (toks[i - 1]!.value === "def" || toks[i - 1]!.value === "class")) continue;
    let start = i;
    while (start >= 2 && toks[start - 1]!.value === "." && toks[start - 2]!.kind === "ident") start -= 2;
    const sym = toks[start - 1]?.value === "=" && toks[start - 2]?.kind === "ident" ? toks[start - 2]!.value : "";
    const c = new PyCursor(toks, i + 1);
    const { config: rawCfg } = readPyCallConfig(c);
    const endPos = c.pos;
    const site: ReadSite = { file: file.path, line: t.line, symbol: sym || t.value, idx, findings };
    const { cfg, at } = readPyConfig(rawCfg, site);
    if (!cfg) continue;

    if (t.value === "define_object") {
      const id = strVal(objMember(cfg, "id"));
      const parsed = id ? parseSrn(id) : null;
      if (!id || !parsed || parsed.kind !== "obj") continue;
      const derivedFrom = readSrnField(objMember(cfg, "derived_from"), { ...site, file: at("derived_from"), symbol: sym || parsed.name });
      const order = parseOrder(readFieldValue(objMember(cfg, "order"), { ...site, file: at("order"), symbol: sym || parsed.name }, "obj-or-arr"));
      const alias = strVal(objMember(cfg, "alias"));
      const version = strVal(objMember(cfg, "version"));
      objects.push({
        id, service: file.service, file: file.path, line: t.line, symbol: sym || parsed.name,
        states: parseStates(readFieldValue(objMember(cfg, "states"), { ...site, file: at("states"), symbol: sym || parsed.name }, "obj-or-arr"), parsed.owner),
        ...(order ? { order } : {}), ...(alias ? { alias } : {}),
        ...(derivedFrom && derivedFrom.length > 0 ? { derived_from: derivedFrom } : {}), ...(version ? { version } : {}),
      });
    } else if (t.value === "define_envelope") {
      const id = strVal(objMember(cfg, "id"));
      if (id && isSrnKind(id, "wire")) {
        const refusals = parseRefusals(readFieldValue(objMember(cfg, "refusals"), { ...site, file: at("refusals"), symbol: sym || id }, "arr"));
        envelopes.push({ id, service: file.service, file: file.path, line: t.line, symbol: sym || id, ...(refusals ? { refusals } : {}) });
      }
    } else if (VERIFIER_PRIMS.has(t.value)) {
      const to = resolveObjOrStr(objMember(cfg, "to"), at("to"), idx);
      if (!to) continue;
      const from = readSrnField(objMember(cfg, "from"), { ...site, file: at("from"), symbol: sym || to }) ?? [];
      const name = strVal(objMember(cfg, "name")) ?? (sym || `transition:${to}`);
      const env = strVal(objMember(cfg, "env"));
      transitions.push({
        name, service: file.service, file: file.path, line: t.line, symbol: sym || name,
        from, to, anchor: parseAnchorExpr(objMember(cfg, "anchor")), ...(env ? { env } : {}), primitive: t.value,
      });
    } else if (DOOR_PRIMS.has(t.value)) {
      const hKey = objMember(cfg, "handlers") ? "handlers" : objMember(cfg, "handler") ? "handler" : "calls";
      const hExpr = objMember(cfg, hKey);
      const sigs: PyDefSignature[] = [];
      if (hExpr?.t === "ident" && funcsByName.has(hExpr.name)) sigs.push(funcsByName.get(hExpr.name)!);
      else if (hExpr?.t === "obj") {
        warnUnreadPyHandlers(hExpr, at(hKey), sym || t.value, findings);
        for (const m of hExpr.members) if (m.value.t === "ident" && funcsByName.has(m.value.name)) sigs.push(funcsByName.get(m.value.name)!);
      }
      const d = buildPyDoorDecl(file, idx, t.value, cfg, t.line, sym, sigs, findings, at);
      if (d) doors.push(d);
    } else if (CLIENT_PRIMS.has(t.value)) {
      const callsExpr = objMember(cfg, "calls");
      const sigs: PyDefSignature[] = [];
      const ranges: [number, number][] = [[start, endPos]];
      if (callsExpr?.t === "ident") {
        const fn = funcsByName.get(callsExpr.name);
        const cls = classesByName.get(callsExpr.name);
        if (fn) { sigs.push(fn); ranges.push([fn.bodyStart, fn.bodyEnd]); }
        else if (cls) { sigs.push(...cls.methods.filter((m) => !m.name.startsWith("_"))); ranges.push([cls.startIdx, cls.endIdx]); }
      } else if (callsExpr?.t === "obj") {
        warnUnreadPyHandlers(callsExpr, at("calls"), sym || t.value, findings);
        for (const m of callsExpr.members) {
          if (m.value.t === "ident" && funcsByName.has(m.value.name)) {
            const fn = funcsByName.get(m.value.name)!;
            sigs.push(fn);
            ranges.push([fn.bodyStart, fn.bodyEnd]);
          }
        }
      }
      const cl = buildPyClientDecl(file, idx, t.value, cfg, t.line, sym, sigs, findings, at);
      if (cl) {
        clients.push(cl);
        recordClientRanges(ranges, cl.out);
      }
    }
  }

  findings.push(...detectPyRawTransports(file, lex, imports, governedRanges, infra));
  findings.push(...detectPyForeignMinted(file, lex, idx, clientAllowRanges));
  return { objects, envelopes, transitions, doors, clients, reads, findings };
}
