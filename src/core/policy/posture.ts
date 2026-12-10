/**
 * G-Posture: deterministic base → head regressions over the graph's external doors, for
 * `pragma check` (code against a base ref, target deltas against their baseline), `pragma diff`
 * and the PR comment. Pure (zero I/O).
 *
 * Blocking: a door loses its auth or gains `none` (`auth-weakened`), admits a principal it did
 * not (`principal-widened`), or delegates to a verifier that no longer terminates auth
 * (`delegated-dangling`). Reported only: a new public or webhook door, or a binding door made
 * reachable (`exposure-widened`): its proof is a first contact after deploy, which no static
 * check can see.
 */

import { compareCodepoints } from "../../contracts/errors";
import type { GraphIngest, Node } from "../../contracts/graph-schema";
import type { BoundaryFinding } from "./engine";

export interface PostureReport {
  /** Findings that fail `pragma check`. */
  readonly blocking: BoundaryFinding[];
  /** Findings reported for review (`exposure-widened`). */
  readonly notices: BoundaryFinding[];
}

const isDoor = (n: Node): boolean => n.kind === "entrypoint";
const kinds = (n: Node | undefined): Set<string> => new Set((n?.auth ?? []).map((a) => a.kind));
const concrete = (n: Node): boolean => (n.auth ?? []).some((a) => a.kind !== "delegated" && a.kind !== "none");

/** Service SRNs that provide at least one door with concrete auth. */
function verifiers(g: GraphIngest): Set<string> {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  for (const e of g.edges) {
    const to = byId.get(e.to);
    if (e.type === "provides" && to !== undefined && isDoor(to) && concrete(to)) out.add(e.from);
  }
  return out;
}

function dangling(door: Node, ok: ReadonlySet<string>): string[] {
  return (door.auth ?? []).flatMap((a) => (a.kind === "delegated" && a.verified_by !== undefined && !ok.has(a.verified_by) ? [a.verified_by] : []));
}

export function checkEntrypointPosture(base: GraphIngest, head: GraphIngest): PostureReport {
  const blocking: BoundaryFinding[] = [];
  const notices: BoundaryFinding[] = [];
  const before = new Map(base.nodes.filter(isDoor).map((n) => [n.id, n]));
  const baseOk = verifiers(base);
  const headOk = verifiers(head);

  for (const door of head.nodes.filter(isDoor).sort((a, b) => compareCodepoints(a.id, b.id))) {
    const was = before.get(door.id);
    const reachable = door.exposure === "public" || door.exposure === "webhook";
    if (reachable && (was === undefined || (was.exposure !== "public" && was.exposure !== "webhook"))) {
      const from = was === undefined ? "new door" : `was ${was.exposure ?? "unstated"}`;
      const open = kinds(door).has("none") ? ", unauthenticated" : "";
      notices.push({ rule: "exposure-widened", subject: door.id, message: `${door.id} is reachable as ${door.exposure} (${from}${open}) — its first real contact is owed after deploy` });
    }
    if (was !== undefined) {
      const had = kinds(was);
      const has = kinds(door);
      if (had.size > 0 && has.size === 0) {
        blocking.push({ rule: "auth-weakened", subject: door.id, message: `${door.id} stated auth ${[...had].join(", ")} and now states none — absent auth is never none` });
      } else if (has.has("none") && !had.has("none")) {
        blocking.push({ rule: "auth-weakened", subject: door.id, message: `${door.id} now admits unauthenticated callers (auth was ${[...had].join(", ") || "unstated"})` });
      }
      const prior = new Set(was.principals ?? []);
      const added = (door.principals ?? []).filter((p) => prior.size > 0 && !prior.has(p));
      if (added.length > 0) {
        blocking.push({ rule: "principal-widened", subject: door.id, message: `${door.id} now admits ${added.join(", ")} (was ${[...prior].join(", ")})` });
      }
    }
    const baseDangling = new Set(was === undefined ? [] : dangling(was, baseOk));
    for (const v of dangling(door, headOk)) {
      if (baseDangling.has(v)) continue;
      blocking.push({ rule: "delegated-dangling", subject: door.id, message: `${door.id} delegates auth to ${v}, which provides no door with concrete auth` });
    }
  }
  return { blocking, notices };
}
