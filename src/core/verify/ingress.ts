/**
 * G-Boundary over infra config alone: a Worker with a route, or with `workers_dev` off, must not
 * stay reachable on an account-subdomain or Version URL. Doors do not enter into it. Zero I/O.
 */

import type { V1Finding } from "../../contracts/index";
import type { ParsedWorkspaceV1 } from "../parse/ir";
import type { ScopeIngress } from "../parse/wrangler-facts";

function openFlags({ routes, workersDev, previewUrls }: ScopeIngress): string[] {
  const routed = routes > 0;
  if (!routed && workersDev !== "false") return [];
  return [
    ...(routed && workersDev !== "false" ? [`workers_dev is ${workersDev}`] : []),
    ...(previewUrls !== "false" ? [`preview_urls is ${previewUrls}`] : []),
  ];
}

export function verifyIngress(workspace: ParsedWorkspaceV1): V1Finding[] {
  return (workspace.infraConfigs ?? [...workspace.infraByService.values()]).flatMap((infra) =>
    infra.exposure.ingress.flatMap((scope): V1Finding[] => {
      const flags = openFlags(scope);
      if (flags.length === 0) return [];
      const front = scope.routes > 0 ? "is served by a route or custom domain" : "has workers_dev off";
      return [
        {
          gate: "G-Boundary",
          slug: "ingress-backdoor-url",
          tier: "error",
          file: infra.configFile,
          line: 1,
          symbol: infra.service,
          message: `${scope.where} ${front} but ${flags.join(" and ")}, so its account-subdomain or Version URL can bypass the zone's WAF`,
          fix: `State workers_dev: false and preview_urls: false in ${scope.where}`,
        },
      ];
    }),
  );
}
