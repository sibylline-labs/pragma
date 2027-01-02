/**
 * Verifier 1: G-Boundary
 * Enforces boundary hygiene: no raw `.fetch`/`.send` transport bypasses,
 * explicit typed boundary methods, resolvable `@pragma:obj`/`@pragma:wire` types,
 * and alignment with `cloudflare.config.ts` / `wrangler.*` infra config. Zero I/O.
 */

import { isQueueResSrn, srnOwner, type V1Finding } from "../../contracts/index";
import type { AssembledV1 } from "../graph/assemble";
import { resolveServiceInfra } from "../parse/infra";
import { verifyIngress } from "./ingress";
import type { ParsedWorkspaceV1 } from "../parse/ir";

export function verifyBoundary(workspace: ParsedWorkspaceV1, assembled: AssembledV1): V1Finding[] {
  const findings: V1Finding[] = [
    ...workspace.parseFindings.filter((f) => f.gate === "G-Boundary"),
    ...assembled.assemblyFindings.filter((f) => f.gate === "G-Boundary"),
    ...verifyIngress(workspace),
    ...(workspace.infraProblems ?? []).map((p): V1Finding => ({
      gate: "G-Boundary",
      slug: "wrangler-invalid",
      tier: "error",
      file: p.file,
      line: 1,
      symbol: p.service,
      message: p.what,
      fix: "Fix the file's syntax, or write the values pragma reads as static literals",
    })),
  ];

  const publicConfigs = new Set<string>();
  for (const d of workspace.doors) {
    const infras = resolveServiceInfra(workspace, d.service, d.file);
    const derived = infras.some((i) => i.exposure.exposure === "public") ? "public" : infras[0]?.exposure.exposure;
    const eff = d.authoredExposure ?? derived;
    if (eff === "public" || eff === "webhook") {
      for (const i of infras) publicConfigs.add(i.configFile);
    }
  }

  for (const door of workspace.doors) {
    const infras = resolveServiceInfra(workspace, door.service, door.file);
    if (infras.length === 0) continue;
    const files = infras.map((i) => i.configFile).join(", ");

    if (door.authoredVia === "queue:pull" || (door.from && isQueueResSrn(door.from))) {
      if (door.from && !infras.some((i) => i.queueConsumers.has(door.from!))) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Queue door '${door.door}' consumes '${door.from}' but ${files} declares no queue consumer for it`,
          fix: `Add a queue consumer for '${door.from}' in ${files} or correct the door's queue SRN`,
        });
      }
      continue;
    }

    if (door.authoredExposure && door.authoredExposure !== "cron" && door.authoredExposure !== "queue") {
      if (door.authoredExposure === "binding") {
        for (const infra of infras) {
          if (infra.exposure.exposure === "public" && !publicConfigs.has(infra.configFile)) {
            findings.push({
              gate: "G-Boundary",
              slug: "via-config-mismatch",
              tier: "error",
              file: door.file,
              line: door.line,
              symbol: door.symbol,
              message: `Door '${door.door}' declares exposure='binding' but ${infra.exposure.because} and no public/webhook door covers the Worker`,
              fix: `Restrict ${infra.configFile} to binding-only (workers_dev: false, no routes), or declare a public/webhook door alongside this binding entrypoint`,
            });
          }
        }
        if (infras.every((i) => i.exposure.exposure === "binding") && !door.declared) {
          findings.push({
            gate: "G-Boundary",
            slug: "via-config-mismatch",
            tier: "warn",
            file: door.file,
            line: door.line,
            symbol: door.symbol,
            message: `Door '${door.door}' redundantly restates exposure='binding' already derived from ${files}`,
            fix: "Omit `exposure` on defineDoor so infra config remains the single source of truth",
          });
        }
      } else if (infras.every((i) => i.exposure.exposure === "binding")) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Door '${door.door}' declares exposure='${door.authoredExposure}' but ${infras[0]!.exposure.because}`,
          fix: `Expose a route/domain in ${files} or update the door exposure`,
        });
      } else if (infras.every((i) => i.exposure.exposure === door.authoredExposure) && !door.declared) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "warn",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Door '${door.door}' redundantly restates exposure='${door.authoredExposure}' already derived from ${files}`,
          fix: "Omit `exposure` on defineDoor so infra config remains the single source of truth",
        });
      }
    }
  }

  for (const client of workspace.clients) {
    const infras = resolveServiceInfra(workspace, client.service, client.file);
    if (infras.length === 0) continue;
    const files = infras.map((i) => i.configFile).join(", ");
    const targetSvc = srnOwner(client.to);

    if (client.authoredVia === "queue:push" || isQueueResSrn(client.to)) {
      if (!infras.some((i) => i.queueProducers.has(client.to))) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' publishes to '${client.to}' but ${files} declares no queue producer for it`,
          fix: `Bind '${client.to}' in ${files} queue producers`,
        });
      }
      continue;
    }

    if (client.authoredVia === "binding") {
      const hasMatch = infras.some(
        (i) => targetSvc !== null && i.targetToBindings.has(targetSvc) && (!client.binding || i.serviceBindings.has(client.binding)),
      );
      if (!hasMatch) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' declares via='binding' to '${client.to}' but ${files} has no matching service binding`,
          fix: `Add a service binding to '${targetSvc ?? client.to}' in ${files} or use via='https'`,
        });
      } else if (!client.declared) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "warn",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' redundantly restates via='binding' already derived from ${files}`,
          fix: "Omit `via` on defineClient so service bindings in infra config derive it automatically",
        });
      }
    }
  }

  return findings;
}
