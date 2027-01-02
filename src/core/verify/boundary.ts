/**
 * Verifier 1: G-Boundary
 * Enforces boundary hygiene: no raw `.fetch`/`.send` transport bypasses,
 * explicit typed boundary methods, resolvable `@pragma:obj`/`@pragma:wire` types,
 * and alignment with `cloudflare.config.ts` / `wrangler.*` infra config. Zero I/O.
 */

import { isQueueResSrn, srnOwner, type V1Finding } from "../../contracts/index";
import type { AssembledV1 } from "../graph/assemble";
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

  const servicesWithPublicDoor = new Set(
    workspace.doors
      .filter((d) => {
        const eff = d.authoredExposure ?? workspace.infraByService.get(d.service)?.exposure.exposure;
        return eff === "public" || eff === "webhook";
      })
      .map((d) => d.service),
  );

  for (const door of workspace.doors) {
    const infra = workspace.infraByService.get(door.service);
    if (!infra) continue;

    if (door.authoredVia === "queue:pull" || (door.from && isQueueResSrn(door.from))) {
      if (door.from && !infra.queueConsumers.has(door.from)) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Queue door '${door.door}' consumes '${door.from}' but ${infra.configFile} declares no queue consumer for it`,
          fix: `Add a queue consumer for '${door.from}' in ${infra.configFile} or correct the door's queue SRN`,
        });
      }
      continue;
    }

    if (door.authoredExposure && door.authoredExposure !== "cron" && door.authoredExposure !== "queue") {
      const derived = infra.exposure.exposure;
      if (door.authoredExposure === "binding" && derived === "public" && !servicesWithPublicDoor.has(door.service)) {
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
      } else if ((door.authoredExposure === "public" || door.authoredExposure === "webhook") && derived === "binding") {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Door '${door.door}' declares exposure='${door.authoredExposure}' but ${infra.exposure.because}`,
          fix: `Expose a route/domain in ${infra.configFile} or update the door exposure`,
        });
      } else if (door.authoredExposure === derived && !door.declared) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "warn",
          file: door.file,
          line: door.line,
          symbol: door.symbol,
          message: `Door '${door.door}' redundantly restates exposure='${door.authoredExposure}' already derived from ${infra.configFile}`,
          fix: "Omit `exposure` on defineDoor so infra config remains the single source of truth",
        });
      }
    }
  }

  for (const client of workspace.clients) {
    const infra = workspace.infraByService.get(client.service);
    if (!infra) continue;
    const targetSvc = srnOwner(client.to);

    if (client.authoredVia === "queue:push" || isQueueResSrn(client.to)) {
      if (!infra.queueProducers.has(client.to)) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' publishes to '${client.to}' but ${infra.configFile} declares no queue producer for it`,
          fix: `Bind '${client.to}' in ${infra.configFile} queue producers`,
        });
      }
      continue;
    }

    if (client.authoredVia === "binding") {
      const hasTargetBinding = targetSvc !== null && infra.targetToBindings.has(targetSvc);
      const hasNamedBinding = !client.binding || infra.serviceBindings.has(client.binding);
      if (!hasTargetBinding || !hasNamedBinding) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "error",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' declares via='binding' to '${client.to}' but ${infra.configFile} has no matching service binding`,
          fix: `Add a service binding to '${targetSvc ?? client.to}' in ${infra.configFile} or use via='https'`,
        });
      } else if (!client.declared) {
        findings.push({
          gate: "G-Boundary",
          slug: "via-config-mismatch",
          tier: "warn",
          file: client.file,
          line: client.line,
          symbol: client.symbol,
          message: `Client '${client.symbol}' redundantly restates via='binding' already derived from ${infra.configFile}`,
          fix: "Omit `via` on defineClient so service bindings in infra config derive it automatically",
        });
      }
    }
  }

  return findings;
}
