/**
 * The classes of a service that Workers RPC serves, and the methods a binding holder can call on them.
 * RPC serves prototype members: TypeScript `private` is erased, while `#private`, static and instance
 * fields are never served.
 */

import { literalOf, type LexTok } from "../parse/lex";
import { extractModuleEdges } from "../parse/module-edges";
import { TokenCursor } from "../parse/static-value";
import type { ParsedService, V2Workspace } from "./ir";
import { Modules, relativeModule, type SourceFile } from "./modules";
import type { Span } from "./scopes";

export type HandlerKind = "entrypoint" | "durable-object" | "rpc-target";

export interface HandlerMethod {
  /** `[NAME]` for a computed name, which no door can declare. */
  readonly name: string;
  readonly file: SourceFile;
  readonly line: number;
  readonly body: Span | null;
}

export interface HandlerClass {
  readonly kind: HandlerKind;
  readonly name: string;
  /** The names a binding can select it by; `default` for a default export. */
  readonly exportedAs: ReadonlySet<string>;
  readonly file: string;
  readonly line: number;
  readonly methods: readonly HandlerMethod[];
  /** False when a base class lies outside the repository and could add methods of its own. */
  readonly complete: boolean;
}

interface ClassDecl {
  readonly file: SourceFile;
  readonly name: string;
  readonly at: number;
  readonly abstract: boolean;
  readonly heritage: Span;
  /** Position of the `{` that opens the body. */
  readonly open: number;
}

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

const ALWAYS_RESERVED = new Set(["constructor", "dup"]);
/** Event handlers the runtime refuses to serve as RPC. On an `RpcTarget` they are ordinary methods. */
const HANDLER_RESERVED = new Set(["fetch", "connect", "alarm", "webSocketMessage", "webSocketClose", "webSocketError"]);
const MODIFIERS = new Set(["public", "private", "protected", "static", "override", "async", "abstract", "declare", "readonly", "get", "set", "accessor"]);

const UNSERVED = ["static", "abstract", "declare", "override", "set"];

function rootKind(name: string): HandlerKind | null {
  if (name === "WorkerEntrypoint") return "entrypoint";
  if (name === "RpcTarget") return "rpc-target";
  return name.endsWith("DurableObject") ? "durable-object" : null;
}

function classesOf(file: SourceFile): readonly ClassDecl[] {
  const { toks, scopes } = file;
  return toks.flatMap((t, i) => {
    if (!word(t, "class") || punct(toks[i - 1], ".", "?.") || punct(toks[i + 1], ":", ",", "=", ")", "(", ";", "?")) return [];
    const named = word(toks[i + 1]) && !word(toks[i + 1], "extends", "implements");
    const c = new TokenCursor(toks, named ? i + 2 : i + 1);
    if (c.isPunct("<")) c.skipAngles();
    const from = c.pos;
    while (c.pos < toks.length && !c.isPunct("{")) if (!(c.isPunct("<") && c.skipAngles())) c.skipOne();
    if (!word(toks[from], "extends") || !c.isPunct("{")) return [];
    const bound = scopes.decls.find((d) => d.init?.from === i && d.path.length === 0);
    const name = bound?.name ?? (named ? toks[i + 1]!.value : "default");
    return [{ file, name, at: i, abstract: word(toks[i - 1], "abstract"), heritage: { from: from + 1, to: c.pos }, open: c.pos }];
  });
}

/** Members the class itself puts on its prototype. An `override` adds no name that its base did not already serve. */
function membersOf({ file, open }: ClassDecl): readonly HandlerMethod[] {
  const { toks, scopes } = file;
  const close = scopes.match(open);
  const out = new Map<string, HandlerMethod>();
  let i = open + 1;
  while (i < close) {
    const start = i;
    if (punct(toks[i], "@")) {
      i++;
      while (word(toks[i]) || punct(toks[i], ".")) {
        i++;
        if (punct(toks[i], "(")) { i = scopes.match(i) + 1; break; }
        if (word(toks[i]) && !punct(toks[i - 1], ".")) break;
      }
      continue;
    }
    const mods = new Set<string>();
    while (word(toks[i]) && MODIFIERS.has(toks[i]!.value) && !punct(toks[i + 1], "(", "<", "=", ":", ";", "?", "!", "}")) mods.add(toks[i++]!.value);
    if (punct(toks[i], "{")) { i = scopes.match(i) + 1; continue; }
    if (punct(toks[i], "*")) i++;
    const hidden = punct(toks[i], "#");
    if (hidden) i++;
    const at = toks[i];
    let name: string | null = word(at) || at?.kind === "number" ? at!.value : literalOf(at);
    let end = i + 1;
    if (punct(at, "[")) {
      end = scopes.match(i) + 1;
      // A symbol is never served over RPC.
      name = end === i + 3 && literalOf(toks[i + 1]) !== null ? literalOf(toks[i + 1]) : word(toks[i + 1], "Symbol") ? null : `[${toks.slice(i + 1, end - 1).map((t) => t.value).join("")}]`;
    } else if (name === null) { i = Math.max(end, start + 1); continue; }
    if (punct(toks[end], "?", "!")) end++;
    const served = name !== null && !hidden && !UNSERVED.some((m) => mods.has(m));
    const add = (body: Span | null): void => {
      const overload = name === null ? undefined : out.get(name);
      if (served && name !== null && (body || !overload)) out.set(name, { name, file, line: overload?.line ?? at!.line, body });
    };
    const c = new TokenCursor(toks, end);
    if (c.isPunct("<")) c.skipAngles();
    if (c.isPunct("(")) {
      end = scopes.match(c.pos) + 1;
      if (punct(toks[end], ":")) end = scopes.typeEnd(end + 1, true);
      const body = punct(toks[end], "{") ? { from: end, to: scopes.match(end) + 1 } : null;
      add(body);
      i = Math.max(body ? body.to : end, start + 1);
      continue;
    }
    if (mods.has("accessor")) add(null);
    if (punct(toks[end], ":")) end = scopes.typeEnd(end + 1, false);
    if (punct(toks[end], "=", ">=", ">>=")) end = scopes.exprEnd(end + 1);
    i = Math.max(end, start + 1);
  }
  return [...out.values()];
}

interface Base {
  readonly kind: HandlerKind | null;
  readonly decls: readonly ClassDecl[];
  readonly complete: boolean;
}

export class HandlerScan {
  private readonly modules: Modules;
  private readonly classes = new Map<string, readonly ClassDecl[]>();

  constructor(private readonly ws: V2Workspace, modules = new Modules(ws.sources)) {
    this.modules = modules;
  }

  of(service: ParsedService): readonly HandlerClass[] {
    const mine = this.ws.sources.filter((s) => s.service === service && s.toks?.some((t) => word(t, "class")));
    const out: HandlerClass[] = [];
    for (const { path } of mine) {
      const file = this.modules.file(path)!;
      for (const decl of this.declared(file)) {
        if (decl.abstract) continue;
        const base = this.baseOf(decl, new Set());
        const exportedAs = this.exportNames(service, decl);
        if (!base.kind || (exportedAs.size === 0 && base.kind !== "rpc-target")) continue;
        const methods = new Map<string, HandlerMethod>();
        for (const d of [decl, ...base.decls]) for (const m of membersOf(d)) if (!methods.has(m.name)) methods.set(m.name, m);
        const reserved = (n: string) => ALWAYS_RESERVED.has(n) || (base.kind !== "rpc-target" && HANDLER_RESERVED.has(n));
        out.push({
          kind: base.kind, name: decl.name, exportedAs: exportedAs.size > 0 ? exportedAs : new Set([decl.name]), file: path, line: decl.file.toks[decl.at]!.line,
          methods: [...methods.values()].filter((m) => !reserved(m.name)), complete: base.complete,
        });
      }
    }
    return out;
  }

  private declared(file: SourceFile): readonly ClassDecl[] {
    const known = this.classes.get(file.path) ?? classesOf(file);
    this.classes.set(file.path, known);
    return known;
  }

  /** Includes the names other files of the service re-export the class by, since a Worker's main module often does only that. */
  private exportNames(service: ParsedService, { file, name, at }: ClassDecl): ReadonlySet<string> {
    const out = new Set([...file.exports].filter(([, local]) => local === name).map(([exported]) => exported));
    if (word(file.toks[at - 1], "default")) out.add("default");
    if (out.size === 0) return out;
    for (const s of this.ws.sources) {
      if (s.service !== service || !s.toks) continue;
      for (const e of extractModuleEdges(s.toks).reExports) {
        if (out.has(e.local) && relativeModule(s.path, e.from, (p) => p === file.path)) out.add(e.exported);
      }
    }
    return out;
  }

  private baseOf(decl: ClassDecl, seen: Set<ClassDecl>): Base {
    if (seen.has(decl)) return { kind: null, decls: [], complete: true };
    seen.add(decl);
    const { file, heritage } = decl;
    const stop = file.toks.findIndex((t, i) => i >= heritage.from && word(t, "implements"));
    return this.resolve(file, { from: heritage.from, to: stop >= 0 && stop < heritage.to ? stop : heritage.to }, seen);
  }

  /** The handler class an expression evaluates to: a name, `Base.configure(...)`, `mixin(Base)` or a class expression. */
  private resolve(file: SourceFile, span: Span, seen: Set<ClassDecl>, at = span.from): Base {
    const { toks, scopes } = file;
    let { from } = span;
    while (punct(toks[from], "(")) from++;
    const none: Base = { kind: null, decls: [], complete: false };
    if (word(toks[from], "class")) return this.viaClass(this.declared(file).find((c) => c.at === from), seen) ?? none;
    if (!word(toks[from])) return none;
    const decl = scopes.find(toks[from]!.value, at);
    const member = punct(toks[from + 1], ".") && word(toks[from + 2]) ? toks[from + 2]!.value : undefined;
    const wanted = decl?.imported?.name === "*" ? member : decl?.imported?.name ?? toks[from]!.value;
    const target = decl?.imported
      ? wanted === undefined ? undefined : this.modules.exported(file.path, decl.imported.from, wanted)
      : decl && { file, decl };
    if (target) {
      const { decl: d } = target;
      const cls = this.declared(target.file).find((c) => c.at === d.at - 1);
      if (cls) return this.viaClass(cls, seen)!;
      if (d.init && d.init.from !== span.from) {
        const via = this.resolve(target.file, d.init, seen);
        if (via.kind) return via;
      }
    } else if (wanted !== undefined) {
      const kind = rootKind(wanted);
      if (kind) return { kind, decls: [], complete: true };
      if (member === "configure") return { kind: "durable-object", decls: [], complete: false };
    }
    const open = toks.findIndex((t, i) => i > from && i < span.to && punct(t, "("));
    if (open < 0) return none;
    // `mixin(Base) {` reads as a method whose parameter is `Base`, so names are looked up from outside the brackets.
    for (const arg of scopes.parts(open + 1, scopes.match(open))) {
      if (!word(toks[arg.from])) continue;
      const via = this.resolve(file, arg, seen, at);
      if (via.kind) return { ...via, complete: false };
    }
    return none;
  }

  private viaClass(cls: ClassDecl | undefined, seen: Set<ClassDecl>): Base | null {
    if (!cls) return null;
    const base = this.baseOf(cls, seen);
    return { ...base, decls: [cls, ...base.decls] };
  }
}
