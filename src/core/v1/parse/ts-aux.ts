/**
 * Auxiliary TypeScript extractors for pragma 1.0.0-alpha1: `@pragma:key` / `eris:key`
 * Env reads and raw transport bypass detection (`.fetch(` / `.send(` / `.sendBatch(`).
 * Zero I/O.
 */

import { parse as parseYaml } from "yaml";
import { configSrn, parseSrn, secretSrn, svcSrn, type V1Finding } from "../../../contracts/v1/index";
import type { LexTok } from "../../events/lex";
import type { ServiceInfraFacts } from "./infra";
import type { ParsedReadDecl } from "./ir";
import { extractJsDocs } from "./ts-types";
import type { SourceFileInput } from "./type-index";

const KEY_MARKER_RE = /@?(?:pragma|eris):key(?:\s+(srn:[a-z]+:[^\s*]+))?/;
const IGNORED_SEND_RECEIVERS = new Set(["res", "reply", "response", "ws", "socket", "stream", "ctx"]);

/** Extract `@pragma:key` / `eris:key` declarations on TS Env members into `reads` decls. */
export function extractTsKeyReads(file: SourceFileInput): ParsedReadDecl[] {
  const reads: ParsedReadDecl[] = [];
  const docs = extractJsDocs(file.source);
  const lines = file.source.split(/\r?\n/);

  for (const doc of docs) {
    const m = KEY_MARKER_RE.exec(doc.text);
    if (!m) continue;
    let keyName = "";
    let propLine = doc.endLine + 1;
    for (let ln = doc.endLine; ln < Math.min(lines.length, doc.endLine + 4); ln++) {
      const pm = /^\s*(?:readonly\s+)?["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*\??\s*:/.exec(lines[ln]!);
      if (pm) {
        keyName = pm[1]!;
        propLine = ln + 1;
        break;
      }
    }
    if (m[1]) {
      const p = parseSrn(m[1]);
      if (p && (p.kind === "secret" || p.kind === "flag" || p.kind === "config")) {
        reads.push({
          from: svcSrn(file.service),
          to: m[1],
          service: file.service,
          file: file.path,
          line: propLine,
          symbol: keyName || p.name,
        });
        continue;
      }
    }
    const bodyLines = doc.text
      .replace(/^\/\*\*/, "")
      .replace(/\*\/$/, "")
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*\*\s?/, ""));
    const markerIdx = bodyLines.findIndex((l) => KEY_MARKER_RE.test(l));
    if (markerIdx < 0) continue;
    try {
      const yamlObj = parseYaml(bodyLines.slice(markerIdx + 1).join("\n")) as Record<string, unknown> | null;
      if (!yamlObj || typeof yamlObj !== "object") continue;
      const explicitSrn = typeof yamlObj.srn === "string" ? yamlObj.srn : undefined;
      const owner = typeof yamlObj.owner === "string" ? yamlObj.owner : file.service;
      const type = typeof yamlObj.type === "string" ? yamlObj.type : "plain";
      const required = typeof yamlObj.required === "boolean" ? yamlObj.required : undefined;
      let target: string | null = null;
      if (explicitSrn) {
        const p = parseSrn(explicitSrn);
        if (p && (p.kind === "secret" || p.kind === "flag" || p.kind === "config")) target = explicitSrn;
      }
      if (!target && keyName) target = type === "secret" ? secretSrn(owner, keyName) : configSrn(owner, keyName);
      if (target) {
        reads.push({
          from: svcSrn(file.service),
          to: target,
          service: file.service,
          file: file.path,
          line: propLine,
          symbol: keyName || target,
          ...(required !== undefined ? { required } : {}),
        });
      }
    } catch {
      /* ignore malformed yaml in non-key docblocks */
    }
  }
  return reads;
}

/** Detect raw service-binding `.fetch(` and queue `.send(` / `.sendBatch(` calls outside governed clients. */
export function detectRawTransports(
  file: SourceFileInput,
  toks: readonly LexTok[],
  governedRanges: readonly [number, number][],
  infra: ServiceInfraFacts | undefined,
): V1Finding[] {
  const findings: V1Finding[] = [];
  const inGoverned = (pos: number) => governedRanges.some(([s, e]) => pos >= s && pos < e);

  for (let i = 2; i < toks.length - 1; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || (t.value !== "fetch" && t.value !== "send" && t.value !== "sendBatch")) continue;
    if (toks[i - 1]?.kind !== "punct" || (toks[i - 1]!.value !== "." && toks[i - 1]!.value !== "?.")) continue;
    if (toks[i + 1]?.kind !== "punct" || toks[i + 1]!.value !== "(") continue;
    if (inGoverned(i)) continue;

    const chain: string[] = [];
    let k = i - 2;
    while (k >= 0 && toks[k]!.kind === "ident") {
      chain.unshift(toks[k]!.value);
      if (k >= 2 && toks[k - 1]!.kind === "punct" && (toks[k - 1]!.value === "." || toks[k - 1]!.value === "?.")) {
        k -= 2;
      } else break;
    }
    const leaf = chain.at(-1) ?? "";
    const hasEnv = chain.includes("env");

    if (t.value === "fetch") {
      if (leaf === "globalThis" || leaf === "window" || leaf === "self") continue;
      const isBinding =
        hasEnv ||
        infra?.serviceBindings.has(leaf) ||
        /^[A-Z][A-Z0-9_]+$/.test(leaf) ||
        /binding|service|svc|worker/i.test(leaf);
      if (isBinding) {
        findings.push({
          gate: "G-Boundary",
          slug: "boundary-raw-transport",
          tier: "error",
          file: file.path,
          line: t.line,
          symbol: `${chain.join(".")}.fetch`,
          message: `Raw transport call '${chain.join(".")}.fetch(...)' bypasses governed client boundary`,
          fix: "Wrap this call inside defineClient(...), bffClient(...), or rpcBoundary(...)",
        });
      }
    } else {
      if (IGNORED_SEND_RECEIVERS.has(leaf)) continue;
      const isQueue =
        hasEnv || infra?.queueProducerBindings.has(leaf) || /^[A-Z][A-Z0-9_]+$/.test(leaf) || /queue/i.test(leaf);
      if (isQueue) {
        findings.push({
          gate: "G-Boundary",
          slug: "boundary-raw-transport",
          tier: "error",
          file: file.path,
          line: t.line,
          symbol: `${chain.join(".")}.${t.value}`,
          message: `Raw queue transport '${chain.join(".")}.${t.value}(...)' bypasses governed queueClient boundary`,
          fix: 'Publish through queueClient(...) or defineClient({ via: "queue:push", ... })',
        });
      }
    }
  }
  return findings;
}
