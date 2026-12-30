/** What a service's source reaches, read from a `GraphV1`: outbound calls and the keys it reads. */

import type { GraphV1 } from "../../../contracts/index";
import type { ParsedClient, ParsedService } from "../ir";

export interface SourceCall {
  readonly to: string;
  readonly via?: ParsedClient["via"];
  readonly file: string;
  readonly line: number;
}

export interface SourceKey {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export interface ServiceSourceFacts {
  readonly calls: readonly SourceCall[];
  readonly keys: readonly SourceKey[];
  /** `reachKey`s the service calls, from itself or one of its doors. */
  readonly reached: ReadonlySet<string>;
}

export const NO_SOURCE_FACTS: ServiceSourceFacts = { calls: [], keys: [], reached: new Set() };

const SVC = "srn:svc:";
const CLIENT_VIAS: readonly string[] = ["binding", "https", "queue:push", "ws"];

/** A door target and its service count as one target, so a declared `srn:svc:x` covers a call to `srn:door:x/y`. */
export function reachKey(to: string): string {
  if (to.startsWith(SVC)) return to;
  if (to.startsWith("srn:door:")) return `${SVC}${to.slice("srn:door:".length).split("/")[0]}`;
  return to;
}

/** An external resource such as `srn:res:stripe/service/stripe`, without its scheme. */
export function vendorOf(to: string): string | null {
  if (!to.startsWith("srn:res:")) return null;
  const res = to.slice("srn:res:".length);
  return res.startsWith("cloudflare/") ? null : res;
}

export function sourceFactsOf(graph: GraphV1): ReadonlyMap<string, ServiceSourceFacts> {
  const calls = new Map<string, SourceCall[]>();
  const keys = new Map<string, SourceKey[]>();
  const inSource = new Map<string, Set<string>>();
  const inPragma = new Map<string, Set<string>>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T): void => void (m.get(k)?.push(v) ?? m.set(k, [v]));
  for (const e of graph.edges) {
    const caller = e.type === "calls" && (e.from.startsWith(SVC) || e.from.startsWith("srn:door:")) ? reachKey(e.from).slice(SVC.length) : null;
    if (caller !== null) {
      const reach = e.provenance === "declared" ? inPragma : inSource;
      reach.set(caller, (reach.get(caller) ?? new Set()).add(reachKey(e.to)));
      // The projection of a declaration is not evidence of what source does.
      if (e.provenance === "declared") continue;
    }
    // A client written from a door is the door's service calling out.
    const fromDoor = e.type === "calls" && e.from.startsWith("srn:door:");
    if (!e.from.startsWith(SVC) && !fromDoor) continue;
    const service = reachKey(e.from).slice(SVC.length);
    const at = e.declarations[0] ?? { path: "", line: 1 };
    if (e.type === "reads") {
      push(keys, service, { name: e.to.slice(e.to.lastIndexOf("/") + 1), file: at.path, line: at.line });
    } else if (reachKey(e.to) !== reachKey(e.from)) {
      push(calls, service, { to: e.to, ...(CLIENT_VIAS.includes(e.via) ? { via: e.via as ParsedClient["via"] } : {}), file: at.path, line: at.line });
    }
  }
  const out = new Map<string, ServiceSourceFacts>();
  for (const name of new Set([...inSource.keys(), ...inPragma.keys(), ...keys.keys()])) {
    // A service that declares no client in source has its pragma.ts as the only declaration to go by.
    out.set(name, { calls: calls.get(name) ?? [], keys: keys.get(name) ?? [], reached: inSource.get(name) ?? inPragma.get(name) ?? new Set() });
  }
  return out;
}

const vendorKey = (v: string): string => `srn:res:${v.replace(/^srn:res:/, "")}`;

/** Every target a `pragma.ts` declares for the service, as `reachKey`s. */
export function declaredReach(service: ParsedService): ReadonlySet<string> {
  return new Set([...service.vendors.map(vendorKey), ...service.clients.map((c) => reachKey(c.to))]);
}

/** Source calls and keys with no declaration, so the archetype rules judge them as they judge declared ones. */
export function undeclaredOf(service: ParsedService, facts: ServiceSourceFacts | undefined): Pick<ServiceSourceFacts, "calls" | "keys"> {
  if (!facts || service.planned !== undefined) return NO_SOURCE_FACTS;
  const reach = declaredReach(service);
  const declaredKeys = new Set(service.keys.map((k) => k.name));
  const seen = new Set<string>();
  return {
    calls: facts.calls.filter((c) => !reach.has(reachKey(c.to)) && !seen.has(reachKey(c.to)) && seen.add(reachKey(c.to))),
    keys: facts.keys.filter((k) => !declaredKeys.has(k.name)),
  };
}
