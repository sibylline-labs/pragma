/** G-Archetype: the ingress rule, judged on Worker configs alone. Doors do not enter into it. */

import type { IngressRule } from "../../../contracts/v2/descriptors";
import { serviceExposure, type ScopeIngress } from "../../parse/wrangler-facts";
import type { VerifyContext } from "./context";

function openings(rule: IngressRule, { routes, workersDev, previewUrls }: ScopeIngress): string[] {
  return [
    ...(rule === "binding-only" && routes > 0 ? [`declares ${routes} route(s)`] : []),
    ...(workersDev !== "false" ? [`workers_dev is ${workersDev}`] : []),
    ...(previewUrls !== "false" ? [`preview_urls is ${previewUrls}`] : []),
  ];
}

export function verifyIngressRules(ctx: VerifyContext): void {
  for (const { service, archetype, mode } of ctx.services) {
    const rule = archetype?.graph?.ingress;
    if (!rule) continue;
    const configs = ctx.ws.infra
      .filter((u) => u.service === service)
      .map((u) => ({ file: u.config.file, scopes: serviceExposure(u.config).ingress }));
    const report = (symbol: string, why: string) =>
      ctx.emit({
        gate: "G-Archetype", slug: "arch-ingress-forbidden", service: service.name, symbol,
        message: `${archetype.name} '${service.name}' is ${rule}, but ${why}`,
      }, service, mode);
    for (const { file, scopes } of configs) {
      const bad = scopes.flatMap((s) => {
        const why = openings(rule, s);
        return why.length ? [`${s.where} ${why.join(" and ")}`] : [];
      });
      if (bad.length) report(file, bad.join("; "));
    }
    const unrouted = configs.length > 0 && configs.every((c) => c.scopes.every((s) => s.routes === 0));
    if (rule === "custom-domain-only" && unrouted) {
      report(service.name, `${configs.map((c) => c.file).join(", ")} declares no route or custom domain`);
    }
  }
}
