/**
 * Resolves references between `pragma.ts` files. A symbol means the declaration in the
 * nearest enclosing directory; failing that, the only declaration of that name in the
 * repository. Several candidates at the same distance, or none, is unresolved.
 */

import type { ArchetypeSpec, PropertyPackSpec, ZoneArchetypeSpec } from "../../contracts/v2/descriptors";
import type { ParsedArchetype, ParsedObject, ParsedService, ParsedTenant, ParsedZone, ParsedZoneArchetype, PragmaFile, ReadProblem, Ref, V2Workspace } from "./ir";
import { dirName, isWithin } from "./paths";

interface Decl<T> {
  readonly symbol: string;
  /** What a string literal reference names. */
  readonly literal: string;
  readonly dir: string;
  readonly value: T;
}

class Table<T> {
  constructor(private readonly decls: readonly Decl<T>[]) {}

  find(ref: Ref, fromDir: string): { readonly value: T } | "missing" | "ambiguous" {
    const named = this.decls.filter((d) => (ref.kind === "symbol" ? d.symbol : d.literal) === ref.name);
    const near = named.filter((d) => isWithin(fromDir, d.dir));
    const depth = Math.max(...near.map((d) => d.dir.length));
    const pool = near.length > 0 ? near.filter((d) => d.dir.length === depth) : named;
    if (pool.length === 0) return "missing";
    return pool.length === 1 ? { value: pool[0]!.value } : "ambiguous";
  }
}

export type Archetype = Omit<ArchetypeSpec, "_tag">;
export type ZoneArchetype = Omit<ZoneArchetypeSpec, "_tag">;

export class Resolver {
  readonly problems: ReadProblem[] = [];
  private readonly archetypes: Table<Archetype>;
  private readonly zoneArchetypes: Table<ZoneArchetype>;
  private readonly tenants: Table<true>;
  private readonly objects: Table<ParsedObject>;
  /** The packs an estate lists: supplied or shipped packs it leaves out do not apply. */
  readonly usedPacks: readonly PropertyPackSpec[];

  constructor(ws: V2Workspace) {
    const files = ws.pragmaFiles;
    const local = <T extends { symbol: string; file: string }>(pick: (f: PragmaFile) => readonly T[], literal: (x: T) => string): Decl<T>[] =>
      files.flatMap((f) => pick(f).map((x) => ({ symbol: x.symbol, literal: literal(x), dir: dirName(x.file), value: x })));
    const supplied = this.suppliedPacks(ws);
    this.usedPacks = supplied;
    const shipped = <T extends { name: string }>(items: readonly T[]): Decl<T>[] =>
      items.map((x) => ({ symbol: x.name, literal: x.name, dir: "", value: x }));

    this.archetypes = new Table<Archetype>([
      ...local<ParsedArchetype>((f) => f.archetypes, (a) => a.name),
      ...shipped(supplied.flatMap((p) => p.archetypes ?? [])),
    ]);
    this.zoneArchetypes = new Table<ZoneArchetype>([
      ...local<ParsedZoneArchetype>((f) => f.zoneArchetypes, (a) => a.name),
      ...shipped(supplied.flatMap((p) => p.zoneArchetypes ?? [])),
    ]);
    this.tenants = new Table<true>([
      ...local<ParsedTenant>((f) => f.tenants, (t) => t.name),
      ...shipped(supplied.flatMap((p) => p.tenants ?? [])),
    ].map((d) => ({ ...d, value: true as const })));
    this.objects = new Table<ParsedObject>(local<ParsedObject>((f) => f.objects, (o) => o.id));
  }

  /** Packs an estate lists. A pack declared in the repository contributes through its own files. */
  private suppliedPacks(ws: V2Workspace) {
    const declared = new Set(ws.pragmaFiles.flatMap((f) => f.packs).flatMap((p) => [p.symbol, p.name]));
    const used = new Set<string>();
    for (const estate of ws.pragmaFiles.flatMap((f) => f.estates)) {
      for (const ref of estate.packRefs) {
        if (Object.hasOwn(ws.packs, ref.name)) used.add(ref.name);
        else if (!declared.has(ref.name)) this.report(ref, estate.file, "estate", "property pack", "missing");
      }
    }
    return [...used].map((name) => ws.packs[name]!);
  }

  private report(ref: Ref, file: string, symbol: string, what: string, why: "missing" | "ambiguous"): void {
    const detail = why === "missing" ? "is not declared" : "has several declarations and none is nearer";
    this.problems.push({ file, line: ref.line, symbol, what: `${what} '${ref.name}' ${detail}` });
  }

  private lookup<T>(table: Table<T>, ref: Ref | null, at: { file: string }, symbol: string, what: string): T | null {
    if (!ref) return null;
    const hit = table.find(ref, dirName(at.file));
    if (typeof hit === "object") return hit.value;
    this.report(ref, at.file, symbol, what, hit);
    return null;
  }

  archetypeOf(s: ParsedService): Archetype | null {
    return this.lookup(this.archetypes, s.archetypeRef, s, s.name, "archetype");
  }

  hasTenant(s: ParsedService): boolean {
    return this.lookup(this.tenants, s.tenantRef, s, s.name, "tenant") === true;
  }

  zoneArchetypeOf(z: ParsedZone): ZoneArchetype | null {
    return this.lookup(this.zoneArchetypes, z.archetypeRef, z, z.name, "zone archetype");
  }

  object(ref: Ref, at: { file: string }, symbol: string): ParsedObject | null {
    return this.lookup(this.objects, ref, at, symbol, "object");
  }
}
