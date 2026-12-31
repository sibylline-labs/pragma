/**
 * State-anchor derivation and forward `trust_anchors` propagation across
 * `calls` edges (including `producer -> queue -> consumer`, `cron -> door`,
 * sync BFF `out[]` return proofs, and multi-hop internal calls). Zero I/O.
 */

import {
  anchorKey,
  baseObjectSrn,
  combineAllOf,
  combineAnyOf,
  isCronResSrn,
  isQueueResSrn,
  objectStateOf,
  srnOwner,
  stripSrnVersion,
  type TrustAnchorExpr,
  type V1CallEdge,
  type V1Node,
  type V1Transition,
} from "../../contracts/index";

/** A service or door SRN: the only kinds whose `srnOwner` names a service (a `res:` owner is the platform). */
function isServiceSideSrn(srn: string): boolean {
  return srn.startsWith("srn:svc:") || srn.startsWith("srn:door:");
}

/** One anchored mint: its own anchor joined with every settled upstream, plus upstream states in the same cycle. */
interface MintTerm {
  readonly anchor: TrustAnchorExpr;
  readonly cyclic: readonly string[];
}

/** Most alternative proofs a cyclic state may carry while it settles. */
const MAX_CYCLE_PROOFS = 256;

/** Group `keys` into strongly connected components, each after every component it depends on. */
function dependencyOrder(keys: readonly string[], dependsOn: (key: string) => readonly string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const out: string[][] = [];
  const visit = (key: string): number => {
    index.set(key, index.size);
    low.set(key, index.get(key)!);
    stack.push(key);
    open.add(key);
    for (const dep of dependsOn(key)) {
      if (!index.has(dep)) low.set(key, Math.min(low.get(key)!, visit(dep)));
      else if (open.has(dep)) low.set(key, Math.min(low.get(key)!, index.get(dep)!));
    }
    if (low.get(key) === index.get(key)) {
      const component = stack.splice(stack.lastIndexOf(key));
      for (const member of component) open.delete(member);
      out.push(component);
    }
    return low.get(key)!;
  };
  for (const key of keys) if (!index.has(key)) visit(key);
  return out;
}

/** Drop every proof that contains another proof, smallest first. */
function absorb(proofs: readonly ReadonlySet<string>[]): ReadonlySet<string>[] {
  const kept: ReadonlySet<string>[] = [];
  for (const proof of [...proofs].sort((a, b) => a.size - b.size)) {
    if (!kept.some((k) => [...k].every((term) => proof.has(term)))) kept.push(proof);
  }
  return kept;
}

/**
 * Settle mutually dependent states as sets of mint anchors. Every round only tightens a state, and
 * absorption keeps one spelling per meaning, so the rounds end. Past `MAX_CYCLE_PROOFS` a state keeps
 * only its mints' own anchors, which claims less trust than the exact answer.
 */
function settleCycle(terms: ReadonlyMap<string, readonly MintTerm[]>): Map<string, TrustAnchorExpr | null> {
  const byKey = new Map([...terms.values()].flat().map((t) => [anchorKey(t.anchor), t.anchor]));
  let proofs = new Map([...terms.keys()].map((state) => [state, [new Set<string>()] as ReadonlySet<string>[]]));
  for (let changed = true; changed; ) {
    changed = false;
    const next = new Map<string, ReadonlySet<string>[]>();
    for (const [state, mints] of terms) {
      const size = (t: MintTerm): number => t.cyclic.reduce((n, up) => n * proofs.get(up)!.length, 1);
      if (mints.reduce((n, t) => n + size(t), 0) > MAX_CYCLE_PROOFS) {
        return new Map([...terms].map(([key, own]) => [key, combineAnyOf(own.map((t) => t.anchor))]));
      }
      const settled = absorb(
        mints.flatMap((t) =>
          t.cyclic.reduce<ReadonlySet<string>[]>(
            (acc, up) => acc.flatMap((a) => proofs.get(up)!.map((b) => new Set([...a, ...b]))),
            [new Set([anchorKey(t.anchor)])],
          ),
        ),
      );
      const previous = proofs.get(state)!;
      const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
        a.size === b.size && [...a].every((term) => b.has(term));
      if (settled.length !== previous.length || !settled.every((p) => previous.some((q) => same(p, q)))) changed = true;
      next.set(state, settled);
    }
    proofs = next;
  }
  return new Map(
    [...proofs].map(([state, sets]) => [
      state,
      combineAnyOf(sets.map((proof) => combineAllOf([...proof].map((key) => byKey.get(key))))),
    ]),
  );
}

/** Compute derived `TrustAnchorExpr | null` for every minted object state, upstream states first. */
export function computeStateAnchors(
  transitions: readonly V1Transition[],
  nodes: ReadonlyMap<string, V1Node>,
): Map<string, TrustAnchorExpr | null> {
  const anchors = new Map<string, TrustAnchorExpr | null>();
  const mints = new Map<string, { upstream: string[]; anchor: TrustAnchorExpr }[]>();
  const unanchored = new Set<string>();

  const isEntryState = (objSrn: string): boolean => {
    const base = baseObjectSrn(objSrn);
    const st = objectStateOf(objSrn);
    if (!base || !st) return false;
    return nodes.get(base)?.states?.[st]?.kind === "entry";
  };

  for (const t of transitions) {
    const key = stripSrnVersion(t.to);
    anchors.set(key, null);
    if (t.anchor === null) {
      unanchored.add(key);
      continue;
    }
    const upstream = t.from.filter((f) => !isEntryState(f)).map(stripSrnVersion);
    mints.set(key, [...(mints.get(key) ?? []), { upstream, anchor: t.anchor }]);
  }
  for (const key of unanchored) mints.delete(key);

  const upstreamOf = (key: string): string[] => mints.get(key)!.flatMap((m) => m.upstream).filter((u) => mints.has(u));
  for (const component of dependencyOrder([...mints.keys()], upstreamOf)) {
    const members = new Set(component);
    const terms = new Map<string, MintTerm[]>();
    for (const key of component) {
      terms.set(key, mints.get(key)!.map(({ upstream, anchor }) => ({
        anchor: combineAllOf([...upstream.filter((u) => !members.has(u)).map((u) => anchors.get(u)), anchor])!,
        cyclic: upstream.filter((u) => members.has(u)),
      })));
    }
    for (const [key, settled] of settleCycle(terms)) anchors.set(key, settled);
  }
  return anchors;
}

/**
 * Propagate derived `trust_anchors` forward onto every `calls` edge:
 * 1. Intrinsic anchors from minted `in` object states (or sync BFF minted `out[]` return proof).
 * 2. Platform schedule anchor from probed `cron`/`alarm` resources onto `cron -> door` edges.
 * 3. Forward propagation across `producer -> queue -> consumer` (fail-closed if any producer is unanchored).
 * 4. Forward propagation through internal services whose every incoming door edge is anchored.
 */
export function propagateCallAnchors(
  callEdges: Map<string, V1CallEdge>,
  nodes: ReadonlyMap<string, V1Node>,
  stateAnchors: ReadonlyMap<string, TrustAnchorExpr | null>,
): void {
  for (const [id, edge] of callEdges) {
    if (isCronResSrn(edge.from) && edge.trust_anchors === null) {
      const cronNode = nodes.get(edge.from);
      if (cronNode && (cronNode.probe || cronNode.observed !== undefined)) {
        callEdges.set(id, {
          ...edge,
          trust_anchors: {
            srn: edge.from,
            ...(cronNode.probe ? { probe: cronNode.probe } : {}),
            ...(cronNode.observed !== undefined ? { observed: cronNode.observed } : {}),
            ...(cronNode.env ? { env: cronNode.env } : {}),
          },
        });
        continue;
      }
    }

    const byBase = new Map<string, { anchored: TrustAnchorExpr[]; hasUnanchored: boolean }>();
    for (const obj of edge.in) {
      const base = baseObjectSrn(obj) ?? obj;
      const bucket = byBase.get(base) ?? { anchored: [], hasUnanchored: false };
      const a = stateAnchors.get(stripSrnVersion(obj));
      if (a) bucket.anchored.push(a);
      else bucket.hasUnanchored = true;
      byBase.set(base, bucket);
    }
    const usable: TrustAnchorExpr[] = [];
    for (const bucket of byBase.values()) {
      if (bucket.anchored.length > 0 && !bucket.hasUnanchored) {
        const merged = combineAnyOf(bucket.anchored);
        if (merged) usable.push(merged);
      }
    }
    if (usable.length > 0) {
      callEdges.set(id, { ...edge, trust_anchors: combineAnyOf(usable) });
      continue;
    }

    if (edge.out.length > 0) {
      const outAnchors: TrustAnchorExpr[] = [];
      let allOutAnchored = true;
      for (const obj of edge.out) {
        const a = stateAnchors.get(stripSrnVersion(obj));
        if (a) outAnchors.push(a);
        else { allOutAnchored = false; break; }
      }
      if (allOutAnchored && outAnchors.length > 0) {
        callEdges.set(id, { ...edge, trust_anchors: combineAllOf(outAnchors) });
      }
    }
  }

  const servicesWithExternalDoor = new Set<string>();
  for (const n of nodes.values()) {
    if (n.kind === "door" && (n.exposure === "public" || n.exposure === "webhook")) {
      servicesWithExternalDoor.add(n.owner);
    }
  }

  settleInheritedAnchors(callEdges, servicesWithExternalDoor);
}

/** Edges in `outs` take the `anyOf` of every edge in `deps`, once all of them are anchored. */
interface Join {
  readonly deps: readonly string[];
  readonly outs: string[];
  waiting: number;
}

/**
 * Settle queue consumer edges from their producers and unanchored internal hops from their callers.
 * A join fires once, when its last caller is anchored, so edge order and depth do not matter and a
 * cycle that nothing outside it anchors stays `null`.
 */
function settleInheritedAnchors(callEdges: Map<string, V1CallEdge>, externalServices: ReadonlySet<string>): void {
  const serviceOf = (srn: string): string | null => (isServiceSideSrn(srn) ? (srnOwner(srn) ?? null) : null);
  const incoming = new Map<string, V1CallEdge[]>();
  for (const edge of callEdges.values()) {
    const target = serviceOf(edge.to) ?? edge.to;
    const list = incoming.get(target);
    if (list) list.push(edge);
    else incoming.set(target, [edge]);
  }

  const joins = new Map<string, Join>();
  for (const [id, edge] of callEdges) {
    const queue = isQueueResSrn(edge.from);
    const source = queue ? edge.from : serviceOf(edge.from);
    if (!source || (!queue && (edge.trust_anchors !== null || externalServices.has(source)))) continue;
    const sibling = !queue && serviceOf(edge.to) === source ? edge.to : "";
    const key = `${source} ${sibling}`;
    let join = joins.get(key);
    if (!join) {
      const deps = (incoming.get(source) ?? []).filter((e) => queue || e.to !== edge.to).map((e) => e.id);
      join = { deps, outs: [], waiting: deps.length };
      joins.set(key, join);
    }
    if (join.deps.length === 0) continue;
    join.outs.push(id);
    if (queue) callEdges.set(id, { ...edge, trust_anchors: null });
  }

  const waitingOn = new Map<string, Join[]>();
  for (const join of joins.values()) {
    for (const dep of join.deps) {
      if (callEdges.get(dep)!.trust_anchors !== null) join.waiting--;
      else waitingOn.set(dep, [...(waitingOn.get(dep) ?? []), join]);
    }
  }
  const ready = [...joins.values()].filter((j) => j.waiting === 0 && j.outs.length > 0);
  for (const join of ready) {
    const trust_anchors = combineAnyOf(join.deps.map((dep) => callEdges.get(dep)!.trust_anchors));
    for (const id of join.outs) {
      callEdges.set(id, { ...callEdges.get(id)!, trust_anchors });
      for (const next of waitingOn.get(id) ?? []) if (--next.waiting === 0) ready.push(next);
    }
  }
}
