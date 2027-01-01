/** Shared state of one verification run: resolved declarations and the override engine. */

import { compareCodepoints } from "../../../contracts/errors";
import type { GraphV1, V1Observations } from "../../../contracts/index";
import type { OverrideMode } from "../../../contracts/v2/descriptors";
import { V2_FIXES, type V2Finding, type V2FindingSlug, type V2GateName, type V2OverrideRecord } from "../../../contracts/v2/findings";
import type { AllowComment, Located, ParsedClient, ParsedDoor, ParsedObject, ParsedService, ParsedZone, V2Workspace } from "../ir";
import { NO_SOURCE_FACTS, sourceFactsOf, undeclaredOf, type ServiceSourceFacts, type SourceCall } from "./source-facts";
import { Resolver, type Archetype, type ZoneArchetype } from "../resolve";

const SHARED_FIXES = {
  "anchor-probe-invalid": "use one of the documented probe forms",
  "wrangler-invalid": "write the config as static literals",
} as const;

export interface ServiceFacts {
  readonly service: ParsedService;
  /** Null when the reference does not resolve; that finding is already reported. */
  readonly archetype: Archetype | null;
  readonly hasTenant: boolean;
  readonly objects: readonly ParsedObject[];
  /** An unresolved archetype refuses overrides, since its policy is unknown. */
  readonly mode: OverrideMode;
  /** What the source reaches, or null when the run was given no graph. */
  readonly source: ServiceSourceFacts | null;
  /** Source calls and keys with no declaration; the archetype rules judge them too. */
  readonly undeclared: Pick<ServiceSourceFacts, "calls" | "keys">;
}

/** A source call, shaped as the client the archetype rules judge. */
export function asClient(c: SourceCall): ParsedClient {
  return { key: c.to, to: c.to, file: c.file, line: c.line, ...(c.via ? { via: c.via } : {}) };
}

export interface ZoneFacts {
  readonly zone: ParsedZone;
  readonly archetype: ZoneArchetype | null;
  readonly mode: OverrideMode;
}

export interface RawFinding {
  readonly gate: V2GateName;
  readonly slug: V2FindingSlug;
  readonly service: string;
  readonly symbol: string;
  readonly message: string;
}

export class VerifyContext {
  readonly resolver: Resolver;
  readonly services: readonly ServiceFacts[];
  readonly zones: ReadonlyMap<ParsedZone, ZoneFacts>;
  readonly byName: ReadonlyMap<string, ServiceFacts>;
  readonly doors: ReadonlyMap<string, { readonly service: ParsedService; readonly door: ParsedDoor }>;
  readonly objectOwners = new Map<string, string>();
  private readonly findings = new Map<string, V2Finding>();
  private readonly overrides = new Map<string, V2OverrideRecord>();
  private readonly used = new Set<AllowComment>();

  constructor(
    readonly ws: V2Workspace,
    readonly observations: V1Observations | undefined,
    readonly nowMs: number,
    graph?: GraphV1,
  ) {
    const sourceFacts = graph ? sourceFactsOf(graph, ws) : null;
    this.resolver = new Resolver(ws);
    this.services = ws.services.map((service) => {
      const archetype = this.resolver.archetypeOf(service);
      const source = sourceFacts ? (sourceFacts.get(service.name) ?? NO_SOURCE_FACTS) : null;
      return {
        source, undeclared: undeclaredOf(service, source ?? undefined),
        service, archetype, hasTenant: this.resolver.hasTenant(service),
        objects: service.objectRefs.flatMap((ref) => this.resolver.object(ref, service, service.name) ?? []),
        mode: archetype ? (archetype.overrides?.mode ?? "warn-and-log") : "deny",
      };
    });
    this.zones = new Map(ws.zones.map((zone) => {
      const archetype = this.resolver.zoneArchetypeOf(zone);
      return [zone, { zone, archetype, mode: archetype?.overrides?.mode ?? "deny" }];
    }));
    this.byName = new Map(this.services.map((s) => [s.service.name, s]));
    this.doors = new Map(ws.services.flatMap((service) => service.doors.map((door) => [door.door, { service, door }] as const)));
  }

  /**
   * Records a finding. `// @pragma-allow <slug>: <reason>` on the same line or the line
   * above downgrades it under `warn-and-log` and is refused under `deny`.
   */
  emit(raw: RawFinding, at: Located, mode: OverrideMode): void {
    const allow = this.ws.allows.find((a) => a.file === at.file && a.slug === raw.slug && (a.line === at.line || a.line === at.line - 1));
    const honoured = allow !== undefined && mode === "warn-and-log";
    const suffix = !allow ? "" : honoured ? ` [allowed: ${allow.reason}]` : " [@pragma-allow refused here]";
    const fix = raw.slug in V2_FIXES ? V2_FIXES[raw.slug as keyof typeof V2_FIXES] : SHARED_FIXES[raw.slug as keyof typeof SHARED_FIXES];
    const finding: V2Finding = {
      ...raw, tier: honoured ? "warn" : "error", file: at.file, line: at.line, message: `${raw.message}${suffix}`, fix,
    };
    this.findings.set(JSON.stringify([raw.slug, raw.service, at.file, at.line, raw.message]), finding);
    if (allow) {
      this.used.add(allow);
      const record = { slug: raw.slug, service: raw.service, file: allow.file, line: allow.line, reason: allow.reason, honoured };
      this.overrides.set(JSON.stringify(record), record);
    }
  }

  /** A finding that never blocks and needs no override. */
  warn(raw: RawFinding, at: Located): void {
    const key = JSON.stringify([raw.slug, raw.service, at.file, at.line, raw.message]);
    this.findings.set(key, { ...raw, tier: "warn", file: at.file, line: at.line, fix: V2_FIXES[raw.slug as keyof typeof V2_FIXES] });
  }

  /** Did `// @pragma-allow` at this place match a finding of this run, honoured or refused? */
  matched(allow: AllowComment): boolean {
    return this.used.has(allow);
  }

  results(): { findings: readonly V2Finding[]; overrides: readonly V2OverrideRecord[] } {
    const order = (a: Located & { slug: string }, b: Located & { slug: string }) =>
      compareCodepoints(a.file, b.file) || a.line - b.line || compareCodepoints(a.slug, b.slug);
    return {
      findings: [...this.findings.values()].sort((a, b) => order(a, b) || compareCodepoints(a.message, b.message)),
      overrides: [...this.overrides.values()].sort(order),
    };
  }
}
