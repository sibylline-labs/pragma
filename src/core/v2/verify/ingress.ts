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

function openFlags({ workersDev, previewUrls }: ScopeIngress): string[] {
  return [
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
    const reportRoute = (symbol: string, why: string) =>
      ctx.emit({
        gate: "G-Archetype", slug: "arch-ingress-forbidden", service: service.name, symbol,
        message: `${archetype.name} '${service.name}' is ${label}, but ${why}`,
      }, service, mode);
    for (const { file, scopes } of configs) {
      const routed = rule === "binding-only"
        ? scopes.flatMap((s) => (s.routes > 0 ? [`${s.where} declares ${s.routes} route(s)`] : []))
        : [];
      if (routed.length) reportRoute(file, routed.join("; "));
      const flags = scopes.flatMap((s) => {
        const why = openFlags(s);
        return why.length ? [`${s.where} ${why.join(" and ")}`] : [];
      });
      if (flags.length) {
        // Never overridable: a route-presence waiver must not silence open or omitted backdoor flags.
        ctx.emit({
          gate: "G-Archetype", slug: "arch-ingress-backdoor-open", service: service.name, symbol: file,
          message: `${archetype.name} '${service.name}' is ${label}, but ${flags.join("; ")}`,
        }, service, "deny");
      }
    }
    const unrouted = configs.length > 0 && configs.every((c) => c.scopes.every((s) => s.routes === 0));
    if (rule === "custom-domain-only" && unrouted) {
      reportRoute(service.name, `${configs.map((c) => c.file).join(", ")} declares no route or custom domain`);
    }
  }
}
