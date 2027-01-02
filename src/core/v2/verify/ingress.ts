/** G-Archetype: the ingress rule, judged on Worker configs (and door exposure under `custom-domain-if-public`). */

import type { IngressRule } from "../../../contracts/v2/descriptors";
import { serviceExposure, type ScopeIngress } from "../../parse/wrangler-facts";
import type { ParsedService } from "../ir";
import type { VerifyContext } from "./context";

function effectiveRule(rule: IngressRule, service: ParsedService): "binding-only" | "custom-domain-only" {
  if (rule !== "custom-domain-if-public") return rule;
  return service.doors.some((d) => d.exposure === "public" || d.exposure === "webhook")
    ? "custom-domain-only"
    : "binding-only";
}

function openings(rule: "binding-only" | "custom-domain-only", { routes, workersDev, previewUrls }: ScopeIngress): string[] {
  return [
    ...(rule === "binding-only" && routes > 0 ? [`declares ${routes} route(s)`] : []),
    ...(workersDev !== "false" ? [`workers_dev is ${workersDev}`] : []),
    ...(previewUrls !== "false" ? [`preview_urls is ${previewUrls}`] : []),
  ];
}

export function verifyIngressRules(ctx: VerifyContext): void {
  for (const { service, archetype, mode } of ctx.services) {
    const declared = archetype?.graph?.ingress;
    if (!declared) continue;
    const rule = effectiveRule(declared, service);
    const label = declared === rule ? rule : `${rule} (${declared})`;
    const configs = ctx.ws.infra
      .filter((u) => u.service === service)
      .map((u) => ({ file: u.config.file, scopes: serviceExposure(u.config).ingress }));
    const report = (symbol: string, why: string) =>
      ctx.emit({
        gate: "G-Archetype", slug: "arch-ingress-forbidden", service: service.name, symbol,
        message: `${archetype.name} '${service.name}' is ${label}, but ${why}`,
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
