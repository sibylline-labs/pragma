/**
 * State-anchor derivation shared by the graph assembler and `validateGraphV1`: one
 * `TrustAnchorExpr | null` per minted object state, solved as a fixed point. Zero I/O.
 */

import type { TrustAnchorExpr, V1Node, V1Transition } from "./schema";
import { baseObjectSrn, objectStateOf, stripSrnVersion } from "./srn";
import { anchorKey, combineAllOf, combineAnyOf } from "./trust-anchors";

/** One anchored mint: its own anchor joined with every settled upstream, plus upstream states in the same cycle. */
interface MintTerm {
  readonly anchor: TrustAnchorExpr;
  readonly cyclic: readonly string[];
}

/** Most alternative proofs a cyclic state may carry while it settles. */
const MAX_CYCLE_PROOFS = 256;

/**
 * Group `keys` into strongly connected components, each after every component it depends on.
 * The walk keeps its own frames, so a deep chain cannot overflow the call stack.
 */
function dependencyOrder(keys: readonly string[], dependsOn: (key: string) => readonly string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const frames: { readonly key: string; readonly deps: readonly string[]; next: number }[] = [];
  const out: string[][] = [];
  const enter = (key: string): void => {
    index.set(key, index.size);
    low.set(key, index.get(key)!);
    stack.push(key);
    open.add(key);
    frames.push({ key, deps: dependsOn(key), next: 0 });
  };
  const lower = (key: string, to: number): void => {
    low.set(key, Math.min(low.get(key)!, to));
  };
  for (const root of keys) {
    if (!index.has(root)) enter(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const dep = frame.deps[frame.next++];
      if (dep !== undefined) {
        if (!index.has(dep)) enter(dep);
        else if (open.has(dep)) lower(frame.key, index.get(dep)!);
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) lower(parent.key, low.get(frame.key)!);
      if (low.get(frame.key) === index.get(frame.key)) {
        const component = stack.splice(stack.lastIndexOf(frame.key));
        for (const member of component) open.delete(member);
        out.push(component);
      }
    }
  }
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
