/** Which names hold a branded value: annotated with the brand, or read out of a `verifier(...)` call. */

import type { LexTok } from "../parse/lex";
import { extractModuleEdges } from "../parse/module-edges";
import { TokenCursor } from "../parse/static-value";
import { dirName } from "./paths";
import { Scopes, type Decl, type Span } from "./scopes";
import { callsOf } from "./tokens";

/** A minted `value`, or the `effect` that answers one when it is run. */
type Held = "value" | "effect" | null;

/** Is `name`, imported from the module `from`, a `verifier(...)` factory? */
export type FactoryLookup = (from: string, name: string) => boolean;

/** The brand a verifier's result carries. */
const VERIFIER_BRAND = "Minted";
/** Operators that hand their callback the value of the effect before them. */
const TAKES_VALUE = new Set(["flatMap", "andThen", "map", "tap"]);
/** Operators whose result still answers the value of the effect before them. */
const KEEPS_VALUE = new Set([
  "tap", "tapError", "tapErrorTag", "tapDefect", "tapCause", "mapError", "withSpan", "withLogSpan", "annotateLogs", "annotateSpans",
  "retry", "timeout", "orDie", "provide", "provideService", "scoped", "delay", "interruptible", "uninterruptible",
]);

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

export class BrandedNames {
  private readonly toks: readonly LexTok[];
  private readonly scopes: Scopes;
  /** Positions of callback parameters that receive a minted value. */
  private readonly receives = new Set<number>();
  private readonly visiting = new Set<Decl>();

  constructor(toks: readonly LexTok[], private readonly brand: string, private readonly imported: FactoryLookup = () => false) {
    this.toks = toks;
    this.scopes = new Scopes(toks);
    if (brand !== VERIFIER_BRAND) return;
    toks.forEach((t, i) => {
      if (t.kind === "ident" && !punct(toks[i - 1], ".", "?.")) this.chain(i);
    });
  }

  /** Does `name`, used at `pos`, hold a branded value? */
  holds(name: string, pos: number): boolean {
    const d = this.scopes.find(name, pos);
    return d !== undefined && this.declHeld(d) === "value";
  }

  /** Names of the module-level `verifier(...)` constants the file exports. */
  exportedFactories(): ReadonlySet<string> {
    const top = this.scopes.decls.filter((d) => d.scope.from === 0 && this.isFactory(d));
    const out = new Set(top.filter((d) => word(this.toks[d.at - 2], "export")).map((d) => d.name));
    for (const e of extractModuleEdges(this.toks).localExports) if (top.some((d) => d.name === e.local)) out.add(e.exported);
    return out;
  }

  private declHeld(d: Decl): Held {
    if (d.type) return this.annotated(d, d.type) ? "value" : null;
    if (d.kind === "param") return this.receives.has(d.target) ? "value" : null;
    if (d.kind !== "const" || !d.init || this.visiting.has(d)) return null;
    this.visiting.add(d);
    const held = this.held(d.init);
    this.visiting.delete(d);
    if (d.path.length === 0) return held;
    if (held === "value") return "value";
    const { from, to } = d.init;
    const source = to === from + 1 && word(this.toks[from]) ? this.scopes.find(this.toks[from]!.value, from) : undefined;
    return source?.type && source.path.length === 0 && this.annotated(d, source.type) ? "value" : null;
  }

  private annotated(d: Decl, type: Span): boolean {
    const key = d.path[d.path.length - 1];
    if (key === undefined) return this.brandAt(type.from);
    if (key === null) return false;
    if (this.fieldIn(type, key)) return true;
    const name = this.toks[type.from];
    if (type.to !== type.from + 1 || !word(name)) return false;
    return this.toks.some((t, i) => {
      if (!word(t, "interface", "type") || !word(this.toks[i + 1], name!.value)) return false;
      const open = this.toks.findIndex((x, k) => k > i && punct(x, "{", ";"));
      return punct(this.toks[open], "{") && this.fieldIn({ from: open, to: this.scopes.match(open) }, key);
    });
  }

  private brandAt(i: number): boolean {
    return word(this.toks[i], this.brand) && punct(this.toks[i + 1], "<");
  }

  private fieldIn({ from, to }: Span, key: string): boolean {
    for (let i = from; i < to; i++) {
      if (!word(this.toks[i], key)) continue;
      const colon = punct(this.toks[i + 1], "?") ? i + 2 : i + 1;
      if (punct(this.toks[colon], ":") && this.brandAt(colon + 1)) return true;
    }
    return false;
  }

  /** What the whole of an expression holds. Anything not recognised holds nothing. */
  private held({ from, to }: Span): Held {
    const t = this.toks[from];
    if (from >= to) return null;
    if (word(t, "await") || (word(t, "yield") && punct(this.toks[from + 1], "*"))) {
      return this.held({ from: from + (t!.value === "await" ? 1 : 2), to }) === "effect" ? "value" : null;
    }
    if (punct(t, "(") && this.scopes.match(from) === to - 1) return this.held({ from: from + 1, to: to - 1 });
    if (!word(t)) return null;
    const read = this.chain(from);
    return read.end === to ? read.held : null;
  }

  /** Reads `a.b(...).c(...)` from its first name, noting the callbacks a minted value reaches. */
  private chain(from: number): { readonly held: Held; readonly end: number } {
    const names = [this.toks[from]!.value];
    let i = from + 1;
    while (punct(this.toks[i], ".", "?.") && word(this.toks[i + 1])) {
      names.push(this.toks[i + 1]!.value);
      i += 2;
    }
    let args = this.argsAt(i);
    if (!args) {
      const d = this.scopes.find(names[0]!, from);
      const held = d ? this.declHeld(d) : null;
      return { held: held === "effect" && names.length > 1 ? null : held, end: punct(this.toks[i], "!") ? i + 1 : i };
    }
    const piped = names.length > 1 && names[names.length - 1] === "pipe";
    const root = piped && names.length === 2 ? this.scopes.find(names[0]!, from) : undefined;
    let held = piped ? this.fold(root ? this.declHeld(root) : null, args.parts) : this.call(names, from, args.parts);
    i = args.end;
    while (punct(this.toks[i], ".", "?.") && word(this.toks[i + 1])) {
      const method = this.toks[i + 1]!.value;
      args = this.argsAt(i + 2);
      held = args && method === "pipe" ? this.fold(held, args.parts) : null;
      i = args ? args.end : i + 2;
    }
    return { held, end: i };
  }

  private argsAt(i: number): { readonly parts: readonly Span[]; readonly end: number } | null {
    const c = new TokenCursor(this.toks, i);
    if (c.isPunct("<") && !c.skipAngles()) return null;
    if (!c.isPunct("(")) return null;
    const close = this.scopes.match(c.pos);
    return { parts: this.scopes.parts(c.pos + 1, close), end: close + 1 };
  }

  private call(names: readonly string[], at: number, args: readonly Span[]): Held {
    if (this.isMint(names, at)) return "effect";
    const last = names[names.length - 1]!;
    const [first, ...rest] = args;
    if (!first) return null;
    if (last === "pipe") return this.fold(this.held(first), rest);
    if (last === "runPromise") return this.held(first) === "effect" ? "effect" : null;
    if (last === "runSync") return this.held(first) === "effect" ? "value" : null;
    return rest.length > 0 && names.length > 1 ? this.operate(last, this.held(first), rest) : null;
  }

  private fold(start: Held, operators: readonly Span[]): Held {
    return operators.reduce<Held>((held, { from, to }) => {
      let i = from;
      while (word(this.toks[i]) && punct(this.toks[i + 1], ".")) i += 2;
      if (!word(this.toks[i])) return null;
      const args = this.argsAt(i + 1);
      return (args ? args.end : i + 1) === to ? this.operate(this.toks[i]!.value, held, args?.parts ?? []) : null;
    }, start);
  }

  private operate(name: string, held: Held, args: readonly Span[]): Held {
    const effect = held === "effect" ? held : null;
    const callback = args[0];
    if (callback && effect && TAKES_VALUE.has(name)) this.receives.add(this.firstParam(callback.from));
    if (KEEPS_VALUE.has(name)) return effect;
    const last = args[args.length - 1];
    if (!last) return null;
    if (name.startsWith("catch")) return this.body(last, (names) => names[names.length - 1] === "fail") ? effect : null;
    if (name !== "flatMap" && name !== "andThen") return null;
    return this.names(last, (names) => this.isMint(names, last.from)) || this.body(last, (names, at) => this.isMint(names, at)) ? "effect" : null;
  }

  private firstParam(at: number): number {
    let i = word(this.toks[at], "async") ? at + 1 : at;
    if (word(this.toks[i], "function")) while (i < this.toks.length && !punct(this.toks[i], "(")) i++;
    return punct(this.toks[i], "(") ? i + 1 : i;
  }

  /** Is the span exactly a dotted name that passes `test`? */
  private names({ from, to }: Span, test: (names: readonly string[]) => boolean): boolean {
    const part = this.toks.slice(from, to);
    return part.every((t, i) => (i % 2 === 0 ? word(t) : punct(t, "."))) && test(part.filter((t) => word(t)).map((t) => t.value));
  }

  /** Is the span an arrow whose whole body is one call to a name that passes `test`? */
  private body({ from, to }: Span, test: (names: readonly string[], at: number) => boolean): boolean {
    const params = punct(this.toks[from], "(") ? this.scopes.match(from) + 1 : from + 1;
    if (!punct(this.toks[params], "=>")) return false;
    let i = params + 1;
    while (word(this.toks[i]) && punct(this.toks[i + 1], ".")) i += 2;
    return this.argsAt(i + 1)?.end === to && this.names({ from: params + 1, to: i + 1 }, (names) => test(names, params + 1));
  }

  private isMint(names: readonly string[], at: number): boolean {
    const d = this.scopes.find(names[0]!, at);
    if (!d) return false;
    if (d.imported) {
      const target = d.imported.name === "*" ? names[1] : d.imported.name;
      return names.length === (d.imported.name === "*" ? 2 : 1) && target !== undefined && this.imported(d.imported.from, target);
    }
    return names.length === 1 && this.isFactory(d);
  }

  /** `const mint = verifier(...)`, where nothing in the file declares its own `verifier`. */
  private isFactory(d: Decl): boolean {
    if (d.kind !== "const" || !d.init || d.path.length > 0) return false;
    let i = d.init.from;
    while (word(this.toks[i]) && punct(this.toks[i + 1], ".")) i += 2;
    if (!word(this.toks[i]) || this.argsAt(i + 1)?.end !== d.init.to) return false;
    const root = this.scopes.find(this.toks[d.init.from]!.value, d.init.from);
    if (root && !root.imported) return false;
    return this.toks[i]!.value === "verifier" ? i > d.init.from || !root || root.imported!.name === "verifier" : i === d.init.from && root?.imported?.name === "verifier";
  }
}

/** Resolves a relative import to the factories its file exports. One hop: a re-export is not followed. */
export function factoryLookup(sources: readonly { readonly path: string; readonly toks: readonly LexTok[] | null }[]): (path: string) => FactoryLookup {
  const byPath = new Map(sources.map((s) => [s.path, s.toks]));
  const exported = new Map<string, ReadonlySet<string>>();
  const factoriesOf = (path: string): ReadonlySet<string> => {
    const known = exported.get(path) ?? new BrandedNames(byPath.get(path) ?? [], VERIFIER_BRAND).exportedFactories();
    exported.set(path, known);
    return known;
  };
  return (path) => (from, name) => {
    if (!from.startsWith(".")) return false;
    const parts = dirName(path).split("/").filter(Boolean);
    for (const part of from.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    const base = parts.join("/");
    const stem = base.replace(/\.([cm]?)[jt]sx?$/, "");
    const file = [base, ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs"].flatMap((x) => [`${stem}.${x}`, `${base}.${x}`]), `${base}/index.ts`, `${base}/index.tsx`]
      .find((p) => byPath.has(p));
    return file !== undefined && factoriesOf(file).has(name);
  };
}

/** Lines of `as brand<...>` and `<brand<...>>x` assertions, which claim a value was minted without minting it. */
export function forgedCasts(toks: readonly LexTok[], brand: string): readonly number[] {
  const lines: number[] = [];
  toks.forEach((t, i) => {
    if (t.kind !== "ident" || t.value !== brand || !punct(toks[i + 1], "<")) return;
    const prev = toks[i - 1];
    const angle = punct(prev, "<") && !(toks[i - 2]?.kind === "ident" && toks[i - 2]!.value !== "return") && !punct(toks[i - 2], ">", ")", "]");
    if (prev?.kind === "ident" && prev.value === "as" || angle) lines.push(t.line);
  });
  return lines;
}

/**
 * Lines of `call(...)` whose arguments are anything but property paths rooted in a branded name: a
 * literal, arithmetic, a spread, a cast or a name whose own declaration holds no branded value.
 */
export function unbrandedCallArgs(toks: readonly LexTok[], call: string, brand: string, imported?: FactoryLookup): readonly number[] {
  const calls = callsOf(toks).filter((c) => c.chain[c.chain.length - 1] === call);
  if (calls.length === 0) return [];
  const names = new BrandedNames(toks, brand, imported);
  return calls.flatMap((c) => {
    const raw = c.args.some((a, i) => {
      if (a.kind === "punct") return !["{", "}", ":", ",", ".", "?.", "!"].includes(a.value);
      if (a.kind !== "ident") return true;
      const member = punct(c.args[i - 1], ".", "?.");
      const key = punct(c.args[i + 1], ":");
      return !member && !key && !names.holds(a.value, c.at + i);
    });
    return c.args.length === 0 || raw ? [c.line] : [];
  });
}
