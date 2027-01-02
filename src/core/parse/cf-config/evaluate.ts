/**
 * Evaluates a parsed `cloudflare.config.ts` without running it. A value the reader cannot know
 * (an import, `process.env`, a method call) is `OPAQUE` and spreads to what is built from it; the
 * caller refuses the config only when a field it needs is opaque. Reaching an unsupported
 * statement, or branching on an opaque value, throws `ConfigUnreadable`. Pure (zero I/O).
 */

import { BUILDERS, CONFIG_MODULES, ConfigUnreadable, IDENTITIES, ModeRefused, OTHER_MODE, type Expr, type Param, type Pattern, type Stmt } from "./ast";
import { isNullish, MISSING_MODE, OPAQUE, Scope, settleMissing } from "./scope";

export { MISSING_MODE, OPAQUE } from "./scope";

const MAX_DEPTH = 64;
const MAX_CALLS = 20_000;
/** A longer string is opaque, so doubling templates cannot grow without bound. */
const MAX_STRING = 65_536;
const bounded = (s: string): unknown => (s.length > MAX_STRING ? OPAQUE : s);

const isThrow = (s: Stmt): boolean =>
  s.t === "block" ? s.body.length === 1 && isThrow(s.body[0]!) : s.t === "unsupported" && s.what === "`throw`";

export class Fn {
  constructor(readonly params: readonly Param[], readonly body: Expr | readonly Stmt[], readonly scope: Scope) {}
}
/** `defineConfig` and its siblings: they return their argument. */
class Identity {}
/** `bindings`, `triggers`, `exports`: `bindings.queue({ name })` is `{ type: "queue", name }`. */
class BuilderNamespace {}
class Builder {
  constructor(readonly type: string) {}
}

type Flow = { readonly kind: "return"; readonly value: unknown } | { readonly kind: "break" } | null;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && [null, Object.prototype].includes(Object.getPrototypeOf(v));

export class Evaluator {
  /** String literals compared, matched by a `case`, or used as a looked-up object's keys: the candidate modes. */
  readonly literals = new Set<string>();
  /** Objects and arrays an opaque spread or key went into, so a missing field is unknown. */
  private readonly partial = new WeakSet<object>();
  private readonly exported: unknown;
  /** Reading `OTHER_MODE`: a table miss returns `MISSING_MODE` so fallbacks (`??`) clear it. */
  probing = false;
  private depth = 0;
  private calls = 0;

  constructor(module: readonly Stmt[]) {
    const top = new Scope();
    let found: Expr | undefined;
    for (const s of module) {
      if (s.t === "import") this.bindImport(top, s);
      else if (s.t === "const") this.declare(top, s.pattern, () => this.eval(s.init, top));
      else if (s.t === "default") found = s.e;
      else throw new ConfigUnreadable(`line ${s.line}: ${s.t === "unsupported" ? s.what : `a top-level \`${s.t}\``} is outside the static subset`);
    }
    if (found === undefined) throw new ConfigUnreadable("the module has no default export");
    this.exported = this.eval(found, top);
  }

  /** The config in one mode; `undefined` is the default mode. */
  config(mode: string | undefined, isPreview = false): unknown {
    return this.resolve(this.exported, mode, isPreview);
  }

  /** A config input is a value, or a function of the context. */
  resolve(value: unknown, mode: string | undefined, isPreview = false): unknown {
    return value instanceof Fn ? this.call(value, [this.record({ mode, isPreview })]) : value;
  }

  isPartial(v: object): boolean {
    return this.partial.has(v);
  }

  private record(from: Record<string, unknown> = {}): Record<string, unknown> {
    return Object.assign(Object.create(null) as Record<string, unknown>, from);
  }

  private bindImport(scope: Scope, s: Extract<Stmt, { t: "import" }>): void {
    const known = CONFIG_MODULES.has(s.from);
    const member = (name: string): unknown =>
      !known ? OPAQUE : IDENTITIES.has(name) ? new Identity() : BUILDERS.has(name) ? new BuilderNamespace() : OPAQUE;
    for (const { imported, local } of s.names) {
      const all = () => (known ? this.record(Object.fromEntries([...IDENTITIES, ...BUILDERS].map((n) => [n, member(n)]))) : OPAQUE);
      scope.bind(local, imported === null ? all : () => member(imported));
    }
  }

  private declare(scope: Scope, pattern: Pattern, read: () => unknown): void {
    if ("name" in pattern) return scope.bind(pattern.name, read);
    for (const p of pattern.props) {
      scope.bind(p.name, () => {
        const v = this.property(read(), p.key);
        return (v === undefined || v === MISSING_MODE) && p.init !== undefined ? this.eval(p.init, scope) : v;
      });
    }
  }

  private property(obj: unknown, key: unknown): unknown {
    if (obj === MISSING_MODE) return MISSING_MODE;
    if (obj instanceof BuilderNamespace) {
      return typeof key === "string" ? new Builder(key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)) : OPAQUE;
    }
    if (key === OPAQUE) return OPAQUE;
    if (Array.isArray(obj) || isRecord(obj)) {
      const name = String(key);
      if (Object.hasOwn(obj, name)) return (obj as Record<string, unknown>)[name];
      if (isRecord(obj) && !this.partial.has(obj)) return this.probing && name === OTHER_MODE ? MISSING_MODE : undefined;
      return OPAQUE;
    }
    return OPAQUE;
  }

  private call(fn: unknown, args: readonly unknown[]): unknown {
    if (fn instanceof Identity) return args[0];
    if (fn instanceof Builder) {
      const out = this.record({ type: fn.type });
      if (isRecord(args[0])) Object.assign(out, args[0]);
      if (args[0] !== undefined && (!isRecord(args[0]) || this.partial.has(args[0]))) this.partial.add(out);
      return out;
    }
    if (!(fn instanceof Fn)) return OPAQUE;
    if (++this.calls > MAX_CALLS || this.depth >= MAX_DEPTH) throw new ConfigUnreadable("the config calls its functions too many times");
    this.depth++;
    try {
      const scope = new Scope(fn.scope);
      fn.params.forEach((p, i) => {
        const init = p.init;
        this.declare(scope, p.pattern, () => ((args[i] === undefined || args[i] === MISSING_MODE) && init !== undefined ? this.eval(init, scope) : args[i]));
      });
      if (!Array.isArray(fn.body)) return this.eval(fn.body as Expr, scope);
      const flow = this.run(fn.body as readonly Stmt[], scope);
      return flow?.kind === "return" ? flow.value : undefined;
    } finally {
      this.depth--;
    }
  }

  private run(stmts: readonly Stmt[], scope: Scope): Flow {
    for (const s of stmts) if (s.t === "const") this.declare(scope, s.pattern, () => this.eval(s.init, scope));
    for (const s of stmts) {
      let flow: Flow = null;
      if (s.t === "return") return { kind: "return", value: this.eval(s.e, scope) };
      if (s.t === "break") return { kind: "break" };
      if (s.t === "block") flow = this.run(s.body, new Scope(scope));
      else if (s.t === "if") flow = this.run(this.branch(s, scope), new Scope(scope));
      else if (s.t === "switch") flow = this.runSwitch(s, scope);
      else if (s.t !== "const") throw new (isThrow(s) ? ModeRefused : ConfigUnreadable)(`line ${s.line}: ${s.t === "unsupported" ? s.what : `\`${s.t}\``} is outside the static subset`);
      if (flow !== null) return flow;
    }
    return null;
  }

  private branch(s: Extract<Stmt, { t: "if" }>, scope: Scope): readonly Stmt[] {
    const t = this.truth(s.test, scope);
    if (t !== OPAQUE) return t ? s.yes : s.no;
    // Either way such a guard decides only whether the mode deploys, so an unnamed one is read as deploying.
    if (this.probing && s.no.length === 0 && s.yes.length === 1 && isThrow(s.yes[0]!)) return [];
    throw new ConfigUnreadable(`line ${s.line}: a branch depends on a value that is not static`);
  }

  private runSwitch(s: Extract<Stmt, { t: "switch" }>, scope: Scope): Flow {
    const on = this.known(this.eval(s.on, scope), s.line);
    const tests = s.cases.map((c) => (c.test === null ? null : this.known(this.eval(c.test, scope), s.line)));
    for (const t of tests) if (typeof t === "string") this.literals.add(t);
    const hit = s.cases.findIndex((c, i) => c.test !== null && tests[i] === on);
    const from = hit >= 0 ? hit : s.cases.findIndex((c) => c.test === null);
    if (from < 0) return null;
    const flow = this.run(s.cases.slice(from).flatMap((c) => c.body), new Scope(scope));
    return flow?.kind === "break" ? null : flow;
  }

  private known(v: unknown, line: number): unknown {
    if (v === OPAQUE) throw new ConfigUnreadable(`line ${line}: a branch depends on a value that is not static`);
    return v;
  }

  /** A condition's truthiness. A known operand decides `&&`, `||` and `!` whatever an opaque one reads. */
  private truth(e: Expr, scope: Scope): boolean | typeof OPAQUE {
    if (e.t === "not") {
      const v = this.truth(e.e, scope);
      return v === OPAQUE ? OPAQUE : !v;
    }
    if (e.t === "bin" && (e.op === "&&" || e.op === "||")) {
      const decides = e.op === "||";
      const l = this.truth(e.l, scope);
      if (l === decides) return decides;
      const r = this.truth(e.r, scope);
      if (r === decides) return decides;
      return l === OPAQUE || r === OPAQUE ? OPAQUE : !decides;
    }
    const v = this.eval(e, scope);
    return v === OPAQUE ? OPAQUE : v === MISSING_MODE ? false : Boolean(v);
  }

  private eval(e: Expr, scope: Scope): unknown {
    switch (e.t) {
      case "lit":
        return e.v;
      case "opaque":
        return OPAQUE;
      case "id":
        return scope.get(e.name);
      case "fn":
        return new Fn(e.params, e.body, scope);
      case "call":
        return this.call(this.eval(e.fn, scope), e.args.map((a) => this.eval(a, scope)));
      case "tmpl": {
        const parts = e.parts.map((p) => (typeof p === "string" ? p : settleMissing(this.eval(p, scope))));
        return parts.some((p) => p === OPAQUE || (typeof p === "object" && p !== null)) ? OPAQUE : bounded(parts.map(String).join(""));
      }
      case "get": {
        const obj = this.eval(e.obj, scope);
        if (e.key.t !== "lit" && isRecord(obj)) for (const k of Object.keys(obj)) this.literals.add(k);
        return this.property(obj, this.eval(e.key, scope));
      }
      case "cond": {
        const test = this.truth(e.test, scope);
        return test === OPAQUE ? OPAQUE : this.eval(test ? e.yes : e.no, scope);
      }
      case "not": {
        const v = this.truth(e.e, scope);
        return v === OPAQUE ? OPAQUE : !v;
      }
      case "bin":
        return this.binary(e, scope);
      case "arr":
        return this.array(e, scope);
      case "obj":
        return this.object(e, scope);
    }
  }

  private binary(e: Extract<Expr, { t: "bin" }>, scope: Scope): unknown {
    const l = this.eval(e.l, scope);
    if (l === OPAQUE) return OPAQUE;
    if (e.op === "&&") return l && l !== MISSING_MODE ? this.eval(e.r, scope) : l;
    if (e.op === "||") return l && l !== MISSING_MODE ? l : this.eval(e.r, scope);
    if (e.op === "??") return isNullish(l) ? this.eval(e.r, scope) : l;
    const r = this.eval(e.r, scope);
    if (r === OPAQUE) return OPAQUE;
    const lv = settleMissing(l), rv = settleMissing(r);
    if (e.op === "+") return [lv, rv].every((v) => typeof v === "string" || typeof v === "number") ? bounded(String((lv as string) + (rv as string))) : OPAQUE;
    const equality = /^([!=])==?$/.exec(e.op);
    if (equality === null) return OPAQUE;
    for (const side of [e.l, e.r]) if (side.t === "lit" && typeof side.v === "string") this.literals.add(side.v);
    const same = e.op.length === 3 ? lv === rv : lv === rv || (lv == null && rv == null);
    return (equality[1] === "=") === same;
  }

  private array(e: Extract<Expr, { t: "arr" }>, scope: Scope): unknown[] {
    const out: unknown[] = [];
    for (const item of e.items) {
      const v = this.eval(item.e, scope);
      if (!item.spread) out.push(v);
      else if (Array.isArray(v)) {
        out.push(...v);
        if (this.partial.has(v)) this.partial.add(out);
      } else this.partial.add(out);
    }
    return out;
  }

  private object(e: Extract<Expr, { t: "obj" }>, scope: Scope): Record<string, unknown> {
    const out = this.record();
    for (const m of e.members) {
      const v = this.eval(m.value, scope);
      if (m.key !== null) {
        const key = this.eval(m.key, scope);
        if (key === OPAQUE) this.partial.add(out);
        else out[String(key)] = v;
      } else if (isRecord(v)) {
        Object.assign(out, v);
        if (this.partial.has(v)) this.partial.add(out);
      } else if (!isNullish(v) && typeof v !== "boolean") this.partial.add(out);
    }
    return out;
  }
}
