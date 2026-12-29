/**
 * Strict reader over static descriptor literals. A spread, computed key, unknown field
 * or value of the wrong shape is recorded as a problem, so a rule the reader cannot see
 * is reported and never treated as absent.
 */

import { objMember, type PrimitiveCallSite, type StaticExpr } from "../parse/expr-eval";
import type { ReadProblem, Ref } from "./ir";

type ObjExpr = Extract<StaticExpr, { t: "obj" }>;

/** Names every field of `T`, so a field added to a descriptor type must be added here too. */
export type FieldsOf<T> = Readonly<Record<Exclude<keyof T, "_tag">, true>>;

export class DescriptorReader {
  readonly problems: ReadProblem[] = [];

  constructor(
    readonly file: string,
    /** Calls bound to a name in the same file, for `doors: { api }` style references. */
    private readonly locals: ReadonlyMap<string, PrimitiveCallSite>,
  ) {}

  refuse(symbol: string, line: number, what: string): void {
    this.problems.push({ file: this.file, line: Math.max(1, line), symbol, what });
  }

  /** The object literal behind `expr`, checked against the known field names. */
  fields<T>(expr: StaticExpr | undefined, symbol: string, line: number, known: FieldsOf<T>): Fields<T> {
    if (expr?.t !== "obj") {
      this.refuse(symbol, expr?.line ?? line, "expected an object literal");
      return new Fields<T>(this, { t: "obj", members: [], line }, symbol, false);
    }
    const seen = new Set<string>();
    for (const m of expr.members) {
      if (m.key === null) this.refuse(symbol, m.line, "spreads and computed keys cannot be read statically");
      else if (!Object.hasOwn(known, m.key)) this.refuse(symbol, m.line, `unknown field '${m.key}'`);
      else if (seen.has(m.key)) this.refuse(symbol, m.line, `field '${m.key}' appears twice`);
      if (m.key !== null) seen.add(m.key);
    }
    return new Fields<T>(this, expr, symbol, true);
  }

  /** Arguments of a `callee(...)` call, written inline or bound to a name in this file. */
  call(expr: StaticExpr, callee: string, symbol: string): { readonly args: readonly StaticExpr[]; readonly line: number } | null {
    if (expr.t === "call" && expr.callee.split(".").pop() === callee) return { args: expr.args, line: expr.line };
    if (expr.t === "ident") {
      const local = this.locals.get(expr.name);
      if (local?.callee === callee) return { args: local.args, line: local.line };
    }
    this.refuse(symbol, expr.line, `expected ${callee}(...) written in this file`);
    return null;
  }

  /** `key: descriptor` entries of a record literal. */
  entries(expr: StaticExpr | undefined, symbol: string): readonly { readonly key: string; readonly value: StaticExpr }[] {
    if (expr === undefined) return [];
    if (expr.t !== "obj") {
      this.refuse(symbol, expr.line, "expected an object literal");
      return [];
    }
    return expr.members.flatMap((m) => {
      if (m.key !== null) return [{ key: m.key, value: m.value }];
      this.refuse(symbol, m.line, "spreads and computed keys cannot be read statically");
      return [];
    });
  }

  items(expr: StaticExpr | undefined, symbol: string): readonly StaticExpr[] {
    if (expr === undefined) return [];
    if (expr.t === "arr") return expr.items;
    this.refuse(symbol, expr.line, "expected an array literal");
    return [];
  }

  /** A reference by symbol or string; an inline `defineX("Name", ...)` refers by its name. */
  ref(expr: StaticExpr, symbol: string): Ref | null {
    if (expr.t === "ident") return { kind: "symbol", name: expr.name, line: expr.line };
    if (expr.t === "str") return { kind: "literal", name: expr.v, line: expr.line };
    if (expr.t === "call") {
      const [first] = expr.args;
      const named = first?.t === "str" ? first : objMember(first, "id");
      if (named?.t === "str") return { kind: "literal", name: named.v, line: expr.line };
    }
    this.refuse(symbol, expr.line, "expected a declared symbol");
    return null;
  }
}

export class Fields<T> {
  constructor(
    private readonly reader: DescriptorReader,
    private readonly expr: ObjExpr,
    private readonly symbol: string,
    /** False when the literal itself was unreadable, so missing fields are not reported twice. */
    private readonly complete: boolean,
  ) {}

  raw(key: Exclude<keyof T, "_tag"> & string): StaticExpr | undefined {
    const v = objMember(this.expr, key);
    return v?.t === "ident" && v.name === "undefined" ? undefined : v;
  }

  private typed<V>(key: Exclude<keyof T, "_tag"> & string, want: string, read: (e: StaticExpr) => V | undefined): V | undefined {
    const e = this.raw(key);
    if (e === undefined) return undefined;
    const v = read(e);
    if (v === undefined) this.reader.refuse(this.symbol, e.line, `field '${key}' must be ${want}`);
    return v;
  }

  str(key: Exclude<keyof T, "_tag"> & string): string | undefined {
    return this.typed(key, "a non-empty string literal", (e) => (e.t === "str" && e.v.trim() !== "" ? e.v : undefined));
  }

  num(key: Exclude<keyof T, "_tag"> & string): number | undefined {
    return this.typed(key, "a number literal", (e) => (e.t === "num" ? e.v : undefined));
  }

  bool(key: Exclude<keyof T, "_tag"> & string): boolean | undefined {
    return this.typed(key, "true or false", (e) => (e.t === "bool" ? e.v : undefined));
  }

  oneOf<const V extends string>(key: Exclude<keyof T, "_tag"> & string, allowed: readonly V[]): V | undefined {
    return this.typed(key, `one of ${allowed.join(", ")}`, (e) =>
      e.t === "str" ? allowed.find((a) => a === e.v) : undefined);
  }

  strs(key: Exclude<keyof T, "_tag"> & string): readonly string[] | undefined {
    return this.typed(key, "an array of string literals", (e) => {
      if (e.t !== "arr") return undefined;
      const out = e.items.flatMap((x) => (x.t === "str" && x.v.trim() !== "" ? [x.v] : []));
      return out.length === e.items.length ? out : undefined;
    });
  }

  manyOf<const V extends string>(key: Exclude<keyof T, "_tag"> & string, allowed: readonly V[]): readonly V[] | undefined {
    const values = this.strs(key);
    const known = values?.flatMap((v) => allowed.filter((a) => a === v));
    if (values && known && known.length !== values.length) {
      this.reader.refuse(this.symbol, this.raw(key)!.line, `field '${key}' may only hold ${allowed.join(", ")}`);
    }
    return known;
  }

  /** A nested object literal, or undefined when the field is absent. */
  nested<U>(key: Exclude<keyof T, "_tag"> & string, known: FieldsOf<U>): Fields<U> | undefined {
    const e = this.raw(key);
    return e === undefined ? undefined : this.reader.fields<U>(e, this.symbol, e.line, known);
  }

  /** `value`, or `fallback` with a problem recorded when a required field is missing. */
  need<V>(key: Exclude<keyof T, "_tag"> & string, value: V | undefined, fallback: V): V {
    if (value !== undefined) return value;
    if (this.complete && this.raw(key) === undefined) {
      this.reader.refuse(this.symbol, this.expr.line, `required field '${key}' is missing`);
    }
    return fallback;
  }
}

/** Drops undefined members, so optional fields stay absent. */
export function defined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}
