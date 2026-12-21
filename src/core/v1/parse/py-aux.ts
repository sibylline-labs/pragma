/**
 * Auxiliary Python extractors for pragma 1.0.0-alpha1: `BaseSettings` `@pragma:key`
 * custody reads and raw untyped HTTP/queue transport bypass detection. Zero I/O.
 */

import { parse as parseYaml } from "yaml";
import { configSrn, parseSrn, secretSrn, svcSrn, type V1Finding } from "../../../contracts/v1/index";
import type { FileImport } from "./module-edges";
import type { ServiceInfraFacts } from "./infra";
import type { ParsedReadDecl } from "./ir";
import { computePyBlockEnd } from "./py-expr";
import type { PyLexResult, PyTok } from "./py-lex";
import type { SourceFileInput } from "./type-index";

const KEY_MARKER_RE = /^#\s*@?(?:pragma|eris):key(?:\s+(srn:[a-z]+:[^\s#()]+))?(?:\s*\(([^)]*)\))?\s*$/;
const COMMENTED_DECL_RE = /^#\s*(?:class\s+|def\s+|async\s+def\s+|[A-Za-z_][A-Za-z0-9_]*\s*(?::|=))/;
const HTTP_MODULES = new Set(["httpx", "requests", "aiohttp", "urllib3", "urllib.request", "http.client"]);
const HTTP_METHODS = new Set([
  "get", "post", "put", "patch", "delete", "head", "options", "request", "stream", "urlopen",
  "Client", "AsyncClient", "Session", "ClientSession", "PoolManager", "HTTPConnection", "HTTPSConnection",
]);
const HTTP_INSTANCE_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "request", "stream"]);
const HTTP_CLIENT_CLASSES = new Set(["Client", "AsyncClient", "Session", "ClientSession", "PoolManager", "HTTPConnection", "HTTPSConnection"]);
const QUEUE_METHODS = new Set([
  "send", "send_batch", "send_message", "send_message_batch", "publish", "basic_publish",
  "enqueue", "produce", "put_message", "delay", "apply_async",
]);
const CHAINED_QUEUE_METHODS = new Set(["send_message", "send_message_batch", "basic_publish", "publish"]);
const IGNORED_SEND_RECEIVERS = new Set([
  "ws", "websocket", "socket", "stream", "response", "res", "reply", "ctx", "gen", "generator", "coro", "email", "mail", "logger", "log",
]);
const QUEUE_BROKER_LIBS = new Set(["boto3", "pika", "aiokafka", "confluent_kafka", "kombu", "google.cloud.pubsub_v1"]);

function findEnvPrefixesByLine(toks: readonly PyTok[]): { readonly startLine: number; readonly endLine: number; readonly prefix: string }[] {
  const ranges: { startLine: number; endLine: number; prefix: string }[] = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i]!.kind !== "ident" || toks[i]!.value !== "class") continue;
    const startLine = toks[i]!.line;
    let colon = i + 1;
    while (colon < toks.length && toks[colon]!.value !== ":") colon++;
    if (colon >= toks.length) continue;
    const endIdx = computePyBlockEnd(toks, colon, toks[i]!.col);
    const endLine = toks[Math.min(endIdx - 1, toks.length - 1)]?.line ?? startLine;
    for (let k = colon + 1; k < endIdx - 2; k++) {
      if (toks[k]!.value === "env_prefix" && toks[k + 1]!.value === "=" && toks[k + 2]!.kind === "string") {
        ranges.push({ startLine, endLine, prefix: toks[k + 2]!.value });
        break;
      }
    }
  }
  return ranges;
}

function parsePyFieldSymbol(lineText: string, envPrefix: string): { readonly field: string; readonly symbol: string } | null {
  const fm = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?(?:=\s*(.*))?$/.exec(lineText);
  if (!fm) return null;
  const field = fm[1]!;
  if (field === "def" || field === "class" || field === "async" || field === "return") return null;
  const aliasM = /(?:validation_)?alias\s*=\s*(?:AliasChoices\(\s*)?["']([A-Za-z0-9_.-]+)["']/.exec(fm[2] ?? "");
  return { field, symbol: aliasM ? aliasM[1]! : `${envPrefix}${field.toUpperCase()}` };
}

/** Extract `# @pragma:key` / `# eris:key` declarations on Python `BaseSettings` fields (inline, leading, and YAML forms). */
export function extractPyKeyReads(file: SourceFileInput, lex: PyLexResult): ParsedReadDecl[] {
  const reads: ParsedReadDecl[] = [];
  const lines = file.source.split(/\r?\n/);
  const prefixes = findEnvPrefixesByLine(lex.toks);
  const prefixAt = (ln: number): string => prefixes.find((r) => ln >= r.startLine && ln <= r.endLine)?.prefix ?? "";

  const pushRead = (target: string, line: number, symbol: string, required?: boolean) => {
    const p = parseSrn(target);
    if (!p || (p.kind !== "secret" && p.kind !== "flag" && p.kind !== "config")) return;
    reads.push({
      from: svcSrn(file.service), to: target, service: file.service, file: file.path, line, symbol: symbol || p.name,
      ...(required !== undefined ? { required } : {}),
    });
  };

  for (const [ln, comment] of [...lex.comments.entries()].sort((a, b) => a[0] - b[0])) {
    const m = KEY_MARKER_RE.exec(comment);
    if (!m) continue;
    const yamlLines: string[] = [];
    let nextLine = ln + 1;
    let blocked = false;
    while (nextLine <= lines.length) {
      const cText = lex.comments.get(nextLine);
      if (cText !== undefined) {
        if (COMMENTED_DECL_RE.test(cText)) { blocked = true; break; }
        yamlLines.push(cText.replace(/^#\s?/, ""));
        nextLine++;
        continue;
      }
      if ((lines[nextLine - 1] ?? "").trim() === "") { nextLine++; continue; }
      break;
    }
    if (blocked) continue;
    const fieldInfo = nextLine <= lines.length ? parsePyFieldSymbol(lines[nextLine - 1]!, prefixAt(nextLine)) : null;
    if (!fieldInfo) continue;

    if (m[1]) {
      pushRead(m[1], nextLine, fieldInfo.symbol, m[2]?.includes("required") ? true : undefined);
      continue;
    }
    if (yamlLines.length === 0) continue;
    try {
      const y = parseYaml(yamlLines.join("\n")) as Record<string, unknown> | null;
      if (!y || typeof y !== "object") continue;
      const explicitSrn = typeof y.srn === "string" && parseSrn(y.srn) ? y.srn : null;
      const owner = typeof y.owner === "string" ? y.owner : file.service;
      const type = typeof y.type === "string" ? y.type : "plain";
      const required = typeof y.required === "boolean" ? y.required : undefined;
      pushRead(explicitSrn ?? (type === "secret" ? secretSrn(owner, fieldInfo.symbol) : configSrn(owner, fieldInfo.symbol)), nextLine, fieldInfo.symbol, required);
    } catch { /* ignore malformed yaml */ }
  }

  for (const [ln, comment] of [...lex.inlineComments.entries()].sort((a, b) => a[0] - b[0])) {
    const m = KEY_MARKER_RE.exec(comment);
    if (!m?.[1]) continue;
    const fieldInfo = parsePyFieldSymbol((lines[ln - 1] ?? "").split("#")[0] ?? "", prefixAt(ln));
    if (fieldInfo) pushRead(m[1], ln, fieldInfo.symbol, m[2]?.includes("required") ? true : undefined);
  }
  return reads;
}

function collectTrackedTransportVars(
  toks: readonly PyTok[],
  httpModules: ReadonlySet<string>,
  directHttpClasses: ReadonlySet<string>,
  brokerModules: ReadonlySet<string>,
): { readonly httpVars: Set<string>; readonly brokerVars: Set<string> } {
  const httpVars = new Set<string>();
  const brokerVars = new Set<string>();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "ident" && toks[i + 1]?.value === "=") {
      const rhs = toks[i + 2];
      if (rhs?.kind === "ident" && httpModules.has(rhs.value) && toks[i + 3]?.value === "." && toks[i + 4]?.kind === "ident" && HTTP_CLIENT_CLASSES.has(toks[i + 4]!.value)) {
        httpVars.add(t.value);
      } else if (rhs?.kind === "ident" && directHttpClasses.has(rhs.value) && toks[i + 3]?.value === "(") {
        httpVars.add(t.value);
      } else if (rhs?.kind === "ident" && brokerModules.has(rhs.value)) {
        brokerVars.add(t.value);
      }
    }
    if (t.kind === "ident" && t.value === "as" && toks[i + 1]?.kind === "ident") {
      for (let k = Math.max(0, i - 10); k < i; k++) {
        if (toks[k]!.kind === "ident" && (HTTP_CLIENT_CLASSES.has(toks[k]!.value) || directHttpClasses.has(toks[k]!.value))) {
          httpVars.add(toks[i + 1]!.value);
          break;
        }
      }
    }
    if (t.kind === "ident" && toks[i + 1]?.value === ":") {
      for (let k = i + 2; k < Math.min(toks.length, i + 10); k++) {
        const tk = toks[k]!;
        if (tk.kind === "newline" || tk.value === "," || tk.value === ")" || tk.value === "=") break;
        if (tk.kind === "ident" && (HTTP_CLIENT_CLASSES.has(tk.value) || directHttpClasses.has(tk.value))) {
          if (directHttpClasses.has(tk.value) || (toks[k - 1]?.value === "." && toks[k - 2] && httpModules.has(toks[k - 2]!.value))) {
            httpVars.add(t.value);
            break;
          }
        }
      }
    }
  }
  return { httpVars, brokerVars };
}

/** Detect raw untyped Python HTTP (`httpx`/`requests`/`aiohttp`/`urllib`/`urllib3`/`http.client`) and queue calls outside governed clients. */
export function detectPyRawTransports(
  file: SourceFileInput,
  lex: PyLexResult,
  imports: readonly FileImport[],
  governedRanges: readonly [number, number][],
  infra: ServiceInfraFacts | undefined,
): V1Finding[] {
  const findings: V1Finding[] = [];
  const inGoverned = (pos: number) => governedRanges.some(([s, e]) => pos >= s && pos < e);
  const httpModules = new Set<string>(["httpx", "requests", "aiohttp", "urllib3"]);
  const directHttpFns = new Set<string>();
  const directHttpClasses = new Set<string>();
  const brokerModules = new Set<string>();

  for (const imp of imports) {
    if (HTTP_MODULES.has(imp.from)) {
      if (imp.imported === "*") httpModules.add(imp.local);
      else if (HTTP_METHODS.has(imp.imported)) {
        directHttpFns.add(imp.local);
        if (HTTP_CLIENT_CLASSES.has(imp.imported)) directHttpClasses.add(imp.local);
      }
    } else if ((imp.from === "urllib" && imp.imported === "request") || (imp.from === "http" && imp.imported === "client")) {
      httpModules.add(imp.local);
    } else if (QUEUE_BROKER_LIBS.has(imp.from)) {
      brokerModules.add(imp.local);
    }
  }

  const { httpVars, brokerVars } = collectTrackedTransportVars(lex.toks, httpModules, directHttpClasses, brokerModules);

  const pushFinding = (line: number, symbol: string, isQueue: boolean) => {
    findings.push({
      gate: "G-Boundary", slug: "boundary-raw-transport", tier: "error", file: file.path, line, symbol,
      message: isQueue ? `Raw queue transport call '${symbol}(...)' bypasses governed queue_client boundary` : `Raw HTTP transport call '${symbol}(...)' bypasses governed client boundary`,
      fix: isQueue ? 'Publish through @queue_client(...) or define_client(via="queue:push", ...)' : "Wrap outbound HTTP calls inside @client(...) or define_client(...)",
    });
  };

  const scanStream = (toks: readonly PyTok[], hostIdxOverride?: number): void => {
    for (let i = 0; i < toks.length - 1; i++) {
      const t = toks[i]!;
      if (t.kind !== "ident" || toks[i + 1]?.value !== "(" || inGoverned(hostIdxOverride ?? i)) continue;
      if (toks[i - 1]?.kind === "ident" && (toks[i - 1]!.value === "def" || toks[i - 1]!.value === "class")) continue;

      const chain: string[] = [t.value];
      let k = i;
      while (k >= 2 && toks[k - 1]!.value === "." && toks[k - 2]!.kind === "ident") {
        chain.unshift(toks[k - 2]!.value);
        k -= 2;
      }

      if (chain.length === 1) {
        if (directHttpFns.has(t.value)) pushFinding(t.line, t.value, false);
        else if (CHAINED_QUEUE_METHODS.has(t.value) && k >= 2 && toks[k - 1]?.value === "." && toks[k - 2]?.value === ")") {
          pushFinding(t.line, `.${t.value}`, true);
        }
        continue;
      }

      const full = chain.join(".");
      const root = chain[0]!;
      const receiver = chain[chain.length - 2]!;
      const method = chain[chain.length - 1]!;
      const modPrefix = chain.slice(0, -1).join(".");

      if (((httpModules.has(root) || HTTP_MODULES.has(modPrefix)) && HTTP_METHODS.has(method)) || (httpVars.has(receiver) && HTTP_INSTANCE_METHODS.has(method))) {
        pushFinding(t.line, full, false);
        continue;
      }
      if (QUEUE_METHODS.has(method) && !IGNORED_SEND_RECEIVERS.has(receiver)) {
        const isQueue =
          brokerVars.has(receiver) ||
          infra?.queueProducerBindings.has(receiver) ||
          /queue|pubsub|producer|broker|sqs|kafka|topic|channel|task/i.test(receiver) ||
          /^[A-Z][A-Z0-9_]+$/.test(receiver);
        if (isQueue) pushFinding(t.line, full, true);
      }
    }
  };

  scanStream(lex.toks);
  for (const fe of lex.fStringExprs) scanStream(fe.toks, fe.hostTokIdx);
  return findings;
}
