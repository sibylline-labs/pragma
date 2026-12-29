/**
 * Pre-write-verified edits to a service's `pragma.ts`. The edit is written, the workspace is read
 * back and verified, and any error the edit adds restores the original bytes before this returns.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { V2Finding } from "../contracts/v2/findings";
import { insertServiceEntry, verifyV2, type ServiceSection, type V2Workspace } from "../core/index";
import { loadV2Workspace } from "./v2-workspace";

export interface AuthoringResult {
  readonly ok: boolean;
  readonly file?: string;
  /** The text inserted, only on a pass. */
  readonly snippet?: string;
  /** One line: why the edit was refused and where the change belongs, only on a refusal. */
  readonly redirect?: string;
  readonly findings: readonly V2Finding[];
}

export interface DoorInput {
  readonly key: string;
  readonly door?: string;
  readonly accepts: readonly string[];
  readonly entrypoint?: string;
  readonly exposure?: "public" | "webhook" | "binding" | "queue" | "cron";
  readonly allowedCallers?: readonly string[];
  readonly guards?: readonly string[];
}

export interface ClientInput {
  readonly key: string;
  readonly to: string;
  readonly via?: "binding" | "https" | "queue:push" | "ws";
  readonly entrypoint?: string;
}

const fingerprint = (f: V2Finding): string => `${f.slug}|${f.service}|${f.symbol}|${f.message}`;

const IDENT = /^[A-Za-z_$][\w$]*$/;
const q = JSON.stringify;

/** One line naming the refusal and the architectural move that resolves it. */
export function redirectFor(f: V2Finding, serviceDirHint = "apps"): string {
  if (f.slug === "arch-vendor-forbidden" || f.slug === "arch-vendor-limit-exceeded") {
    const vendor = f.symbol.split("/")[0] ?? "vendor";
    return `${f.message}; give the vendor its own IngestWorker: pragma scaffold service ${vendor}-ingest --archetype IngestWorker (${serviceDirHint}/${vendor}-ingest)`;
  }
  return `${f.message}; ${f.fix} (${f.slug})`;
}

function applyVerified(
  rootDir: string,
  serviceName: string,
  section: ServiceSection,
  entryKey: string,
  snippet: string,
  exists: (ws: V2Workspace) => boolean,
): AuthoringResult {
  const ws = loadV2Workspace(rootDir);
  const svc = ws.services.find((s) => s.name === serviceName);
  if (!svc) return { ok: false, findings: [], redirect: `service '${serviceName}' not found (known: ${ws.services.map((s) => s.name).join(", ") || "none"})` };
  if (exists(ws)) return { ok: false, file: svc.file, findings: [], redirect: `${section.slice(0, -1)} '${entryKey}' already exists on '${serviceName}'; choose another key` };

  const abs = join(rootDir, svc.file);
  const before = readFileSync(abs);
  const patched = insertServiceEntry(before.toString("utf8"), serviceName, section, snippet);
  if (patched === null) return { ok: false, file: svc.file, findings: [], redirect: `cannot locate defineService("${serviceName}", { ... }) in ${svc.file}` };

  const known = new Set(verifyV2(ws).errors.map(fingerprint));
  let added: V2Finding[];
  try {
    writeFileSync(abs, patched, "utf8");
    added = verifyV2(loadV2Workspace(rootDir)).errors.filter((f) => !known.has(fingerprint(f)));
  } catch (err) {
    writeFileSync(abs, before);
    throw err;
  }
  if (added.length > 0) {
    writeFileSync(abs, before);
    return { ok: false, file: svc.file, findings: added, redirect: redirectFor(added[0]!) };
  }
  return { ok: true, file: svc.file, snippet, findings: [] };
}

export function addDoor(rootDir: string, serviceName: string, input: DoorInput): AuthoringResult {
  if (!IDENT.test(input.key)) return { ok: false, findings: [], redirect: `door key '${input.key}' must be an identifier` };
  const lines = [
    `    ${input.key}: defineDoor({`,
    `      door: ${q(input.door ?? `srn:door:${serviceName}/${input.key}`)},`,
    ...(input.entrypoint ? [`      entrypoint: ${q(input.entrypoint)},`] : []),
    ...(input.exposure ? [`      exposure: ${q(input.exposure)},`] : []),
    `      accepts: ${q(input.accepts)},`,
    ...(input.allowedCallers ? [`      allowedCallers: ${q(input.allowedCallers)},`] : []),
    ...(input.guards ? [`      guards: ${q(input.guards)},`] : []),
    `    }),`,
  ];
  return applyVerified(rootDir, serviceName, "doors", input.key, lines.join("\n"),
    (ws) => ws.services.some((s) => s.name === serviceName && s.doors.some((d) => d.key === input.key)));
}

export function addClient(rootDir: string, serviceName: string, input: ClientInput): AuthoringResult {
  if (!IDENT.test(input.key)) return { ok: false, findings: [], redirect: `client key '${input.key}' must be an identifier` };
  const lines = [
    `    ${input.key}: defineClient({`,
    `      to: ${q(input.to)},`,
    ...(input.via ? [`      via: ${q(input.via)},`] : []),
    ...(input.entrypoint ? [`      entrypoint: ${q(input.entrypoint)},`] : []),
    `    }),`,
  ];
  return applyVerified(rootDir, serviceName, "clients", input.key, lines.join("\n"),
    (ws) => ws.services.some((s) => s.name === serviceName && s.clients.some((c) => c.key === input.key)));
}
