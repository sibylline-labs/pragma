/** G-Manifest: every declaration was readable, resolvable and unique, and no YAML manifest is left. */

import type { Located } from "../ir";
import type { VerifyContext } from "./context";

function verifyYamlManifests(ctx: VerifyContext): void {
  for (const file of ctx.ws.yamlManifests) {
    ctx.emit({
      gate: "G-Manifest", slug: "yaml-manifest-deprecated", service: "estate", symbol: file,
      message: `'${file}' is no longer read: architecture is declared in directory-level pragma.ts files`,
    }, { file, line: 1 }, "deny");
  }
}

function verifyUnique<T extends Located>(ctx: VerifyContext, what: string, items: readonly T[], keyOf: (x: T) => string): void {
  const first = new Map<string, T>();
  for (const x of items) {
    const key = keyOf(x);
    const prior = first.get(key);
    if (!prior) first.set(key, x);
    else if (key !== "") {
      ctx.emit({
        gate: "G-Manifest", slug: "pragma-ts-duplicate", service: "estate", symbol: key,
        message: `${what} '${key}' is already declared at ${prior.file}:${prior.line}`,
      }, x, "deny");
    }
  }
}

export function verifyManifest(ctx: VerifyContext): void {
  const { ws } = ctx;
  verifyYamlManifests(ctx);
  for (const p of ws.problems) {
    ctx.emit({ gate: "G-Manifest", slug: "pragma-ts-unreadable", service: "estate", symbol: p.symbol, message: `${p.symbol}: ${p.what}` }, p, "deny");
  }
  for (const p of ws.infraProblems) {
    ctx.emit({ gate: "G-Manifest", slug: "wrangler-invalid", service: p.service, symbol: p.symbol, message: p.what }, p, "deny");
  }

  const files = ws.pragmaFiles;
  const packed = Object.values(ws.packs).flatMap((p) => [...(p.archetypes ?? []), ...(p.zoneArchetypes ?? [])])
    .map((a) => ({ name: a.name, file: "property pack", line: 1 }));
  // A second archetype of the same name in a subdirectory would quietly replace the shared rules.
  const archetypes = files.flatMap((f): (Located & { name: string })[] => [...f.archetypes, ...f.zoneArchetypes]);
  verifyUnique(ctx, "archetype", [...packed, ...archetypes], (a) => a.name);
  verifyUnique(ctx, "object", files.flatMap((f) => f.objects), (o) => o.id);
  verifyUnique(ctx, "service", ws.services, (s) => s.name);
  verifyUnique(ctx, "door", ws.services.flatMap((s) => s.doors), (d) => d.door);
}

/** Runs last: other checks resolve references too. */
export function verifyResolved(ctx: VerifyContext): void {
  for (const p of ctx.resolver.problems) {
    ctx.emit({ gate: "G-Manifest", slug: "pragma-ts-unresolved", service: "estate", symbol: p.symbol, message: `${p.symbol}: ${p.what}` }, p, "deny");
  }
}
