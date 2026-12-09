/**
 * Event-flow lint gates over catalogues and flow sites. Pure (zero I/O).
 *
 * - Catalogue: an emitted or consumed kind its transport's catalogue does not list
 *   (`event-uncatalogued`, error). An unreadable governing catalogue suppresses it.
 * - Completeness: a catalogue or descriptor that cannot be read, a typed queue handler
 *   with no `messages:` on a catalogued queue, and a pragma restating a descriptor (errors).
 * - Liveness: a catalogued event nothing emits, or one only archived (warnings).
 */

import type { EventSlug } from "../../contracts/errors";
import type { LintFinding } from "../lint/checks";
import type { QueueEntry } from "../pragma/queue";
import { nearestKind } from "./catalogue";
import type { DescriptorError } from "./descriptors";
import type { CatalogueSet } from "./catalogue-set";
import { resolveEvent, transportId, type FlowSite } from "./flows";

export interface EventGateInput {
  readonly set: CatalogueSet;
  readonly sites: readonly FlowSite[];
  readonly descriptorErrors: readonly DescriptorError[];
  readonly queues: readonly QueueEntry[];
  readonly owningService: (file: string) => string | null | undefined;
}

export function checkEventFlows(input: EventGateInput): LintFinding[] {
  const out: LintFinding[] = [];
  const add = (severity: LintFinding["severity"], slug: EventSlug, file: string, line: number, symbol: string, message: string) =>
    out.push({ severity, slug, file, line, symbol, message });

  for (const f of input.set.failures) {
    add("error", "kind-catalogue-unreadable", f.manifest, 1, `srn:service:${f.owner}`, `discover.kinds ${f.anchor}: ${f.reason} — the catalogue gate for this transport is suppressed until it reads`);
  }
  for (const e of input.descriptorErrors) add("error", "descriptor-unreadable", e.file, e.line, e.symbol, e.message);

  // Catalogue gate, and resolved emits for liveness.
  const emitted = new Set<string>();
  const consumers = new Map<string, (string | null)[]>();
  for (const site of input.sites) {
    for (const kind of site.kinds) {
      const r = resolveEvent(site, kind, input.set);
      if (site.direction === "emit" || site.direction === "relay") emitted.add(r.srn);
      if (site.direction === "consume") consumers.set(r.srn, [...(consumers.get(r.srn) ?? []), site.role]);
      if (site.direction === "relay" || r.catalogued !== false) continue;
      const all = r.governing.flatMap((c) => c.catalogue.kinds);
      const near = nearestKind(all, kind);
      const where = r.governing.map((c) => `${c.catalogue.path}#${c.catalogue.symbol}`).join(", ");
      add(
        "error",
        "event-uncatalogued",
        site.file,
        site.line,
        site.symbol,
        `${kind} on ${transportId(site.transport)} is not in its catalogue (${where}) — correct it to ${near ?? "a kind the catalogue lists"}, or add the kind to the catalogue`,
      );
    }
  }

  // A typed handler on a catalogued queue must say which kinds it moves.
  for (const q of input.queues) {
    if (q.messages !== undefined) continue;
    const svc = input.owningService(q.file);
    if (!svc) continue;
    const governed = input.set.catalogues.some((c) => ("anyQueue" in c.transport) || ("queue" in c.transport && c.transport.queue === q.queue));
    if (!governed) continue;
    add("error", "queue-messages-missing", q.file, q.marker_line, q.symbol, `${q.queue} is governed by an event catalogue, so this ${q.role} must list the kinds it moves in \`messages:\``);
  }

  // A pragma restating what a descriptor already derives.
  const derived = new Set<string>();
  const key = (s: FlowSite, kind: string) => `${s.service}\x00${s.direction}\x00${transportId(s.transport)}\x00${kind}`;
  for (const s of input.sites) if (s.source === "descriptor") for (const k of s.kinds) derived.add(key(s, k));
  for (const s of input.sites) {
    if (s.source !== "pragma" || s.direction === "relay") continue;
    const restated = s.kinds.filter((k) => derived.has(key(s, k)));
    if (restated.length === 0) continue;
    const slug: EventSlug = s.direction === "emit" ? "emits-derived-redundant" : "consumes-derived-redundant";
    add("error", slug, s.file, s.line, s.symbol, `${restated.join(", ")} on ${transportId(s.transport)} is already derived from a descriptor — delete the pragma`);
  }

  // Liveness.
  for (const c of input.set.catalogues) {
    for (const kind of c.catalogue.kinds) {
      const srn = `srn:event:${c.owner}/${kind}`;
      if (!emitted.has(srn)) {
        add("warning", "event-unemitted", c.catalogue.path, c.catalogue.line, c.catalogue.symbol, `${kind} is catalogued but nothing in the estate emits it`);
      }
      const roles = consumers.get(srn);
      if (roles !== undefined && roles.length > 0 && roles.every((r) => r === "archive")) {
        add("warning", "event-archive-only", c.catalogue.path, c.catalogue.line, c.catalogue.symbol, `${kind} is only archived: no consumer handles or relays it`);
      }
    }
  }
  return out;
}

