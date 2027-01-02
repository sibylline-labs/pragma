/** What a Worker's source calls through Hera: the client bag of `createWorker` and `rpcClient(env.X)`. */

import { literalOf, type LexTok } from "../parse/lex";
import { logicalWranglerName } from "../parse/wrangler-facts";
import type { ParsedService, V2Workspace } from "./ir";
import { inlineTemplates } from "./named-calls";
import { Scopes, type Span } from "./scopes";
import { callsOf, importsOf } from "./tokens";

export interface WiredCall {
  /** The service's SRN, or `env.<BINDING>` when neither the Worker config nor a declared client names it. */
  readonly to: string;
  readonly via: "binding";
  readonly file: string;
  readonly line: number;
}

export interface WiredFactoryBinding {
  /** The factory key in `createWorker(..., { clients: { <factory>: ... } })`. */
  readonly factory: string;
  /** The `env.<BINDING>` name read inside the factory. */
  readonly binding: string;
  /** The resolved service SRN, or `env.<BINDING>` when no config or unique client name resolves it. */
  readonly to: string;
  readonly file: string;
  readonly line: number;
}

export interface WiredClients {
  /** Does the service build a Worker with `createWorker`? */
  readonly wired: boolean;
  /** SRNs of the declared clients and bound services that source uses. */
  readonly used: ReadonlySet<string>;
  /** Every `rpcClient(...)` on a binding, declared or not. */
  readonly calls: readonly WiredCall[];
  /** Every binding read by `rpcClient(...)` inside a `createWorker` client factory. */
  readonly factories: readonly WiredFactoryBinding[];
}

const RPC_CLIENTS = ["rpcClient", "httpRpcClient"];
const BAG = "clients";
/** A name in capitals is read as a binding when accessed off a non-type receiver. */
const BINDING_RE = /^[A-Z][A-Z0-9_]*$/;

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));
const inside = (i: number, span: Span): boolean => i >= span.from && i < span.to;
const flat = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const targetKey = (to: string): string => (to.startsWith("srn:door:") ? `srn:svc:${to.slice("srn:door:".length).split("/")[0]}` : to);
const skipParens = (toks: readonly LexTok[], i: number): number => { while (punct(toks[i], "(")) i++; return i; };
const aliased = (toks: readonly LexTok[], names: readonly string[]): ReadonlySet<string> =>
  new Set([...names, ...importsOf(toks).flatMap((i) => (names.includes(i.names[0] ?? "") ? i.names : []))]);

type BindingMap = ReadonlyMap<string, readonly string[] | null>;

/** Bound services by binding name across all config scopes. `null` is a Durable Object, whose owner the ownership gate judges. */
function bindingsOf(ws: V2Workspace, service: ParsedService): BindingMap {
  const out = new Map<string, string[] | null>(service.durableObjects.map((d) => [d.binding, null]));
  for (const { service: owner, config } of ws.infra) {
    if (owner !== service) continue;
    for (const scope of config.scopes) {
      for (const b of scope.services) {
        const srn = `srn:svc:${logicalWranglerName(b.service, config.envKeys)}`;
        const prev = out.get(b.binding);
        if (prev === null) continue;
        if (!prev) out.set(b.binding, [srn]);
        else if (!prev.includes(srn)) prev.push(srn);
      }
      for (const d of scope.durable_objects) out.set(d.name, null);
    }
  }
  return out;
}

/** The unique declared client target a binding is named after: by its key, or by the service it calls. Fails closed on ambiguity. */
function namedTarget(service: ParsedService, binding: string): string | undefined {
  const name = flat(binding);
  const matches = service.clients.filter(
    (c) => flat(c.key) === name || flat(c.to.replace(/^srn:(?:svc|door):/, "").split("/")[0]!) === name,
  );
  const targets = new Set(matches.map((c) => targetKey(c.to)));
  return targets.size === 1 ? matches[0]!.to : undefined;
}

function resolveTargets(bindings: BindingMap, service: ParsedService, name: string, fallbackDirect: boolean): readonly string[] {
  const bound = bindings.get(name);
  if (bound === null) return [];
  if (bound !== undefined) return bound;
  const named = namedTarget(service, name);
  return named !== undefined ? [named] : fallbackDirect ? [`env.${name}`] : [];
}

interface BindingRef {
  readonly name: string;
  readonly at: number;
  /** Is the binding itself the value, and not an object looked up in it? */
  readonly direct: boolean;
}

class WorkerFile {
  readonly scopes: Scopes;
  /** `clients: { key: (env) => ... }`: each factory span, by its client's key. */
  readonly factories: readonly (Span & { readonly key: string })[];

  constructor(readonly toks: readonly LexTok[], private readonly bindings: BindingMap) {
    this.scopes = new Scopes(toks);
    const out: (Span & { readonly key: string })[] = [];
    const seen = new Set<number>();
    const addSpanBag = (span: Span | undefined) => {
      const open = span ? skipParens(toks, span.from) : -1;
      if (open >= 0 && punct(toks[open], "{")) this.collectBag(open, seen, out);
    };
    toks.forEach((t, i) => {
      if (!word(t, BAG) || !punct(toks[i + 1], ":", "=")) return;
      const v = skipParens(toks, i + 2);
      if (punct(toks[v], "{")) this.collectBag(v, seen, out);
      else if (punct(toks[i + 1], ":") && word(toks[v]) && !punct(toks[v + 1], ".", "?.", "(")) addSpanBag(this.declSpan(toks[v]!.value, v));
    });
    for (const d of this.scopes.decls) if (d.name === BAG && d.path.length === 0) addSpanBag(d.init);
    this.factories = out;
  }

  private declSpan(name: string, pos: number): Span | undefined {
    const d = this.scopes.find(name, pos);
    if (!d || d.path.length > 0) return undefined;
    return (d.kind === "const" || d.kind === "variable") && d.init ? d.init : this.scopes.fnBody(d.at);
  }

  private collectBag(open: number, seen: Set<number>, out: (Span & { readonly key: string })[]): void {
    if (seen.has(open)) return;
    seen.add(open);
    const { toks, scopes } = this;
    for (const part of scopes.parts(open + 1, scopes.match(open))) {
      if (punct(toks[part.from], "...")) {
        const ref = skipParens(toks, part.from + 1);
        const span = word(toks[ref]) ? this.declSpan(toks[ref]!.value, ref) : undefined;
        const spread = span ? skipParens(toks, span.from) : -1;
        if (spread >= 0 && punct(toks[spread], "{")) this.collectBag(spread, seen, out);
        continue;
      }
      const computed = punct(toks[part.from], "[") && literalOf(toks[part.from + 1]) !== null && punct(toks[part.from + 2], "]");
      const key = computed ? literalOf(toks[part.from + 1]) : word(toks[part.from]) ? toks[part.from]!.value : literalOf(toks[part.from]);
      const after = computed ? part.from + 3 : part.from + 1;
      if (key === null) continue;
      if (after === part.to && word(toks[part.from])) {
        const span = this.declSpan(key, part.from);
        if (span) out.push({ ...span, key });
        continue;
      }
      out.push({ ...part, key });
      if (!punct(toks[after], ":")) continue;
      let valFrom = after + 1;
      let valTo = part.to;
      while (punct(toks[valFrom], "(") && scopes.match(valFrom) === valTo - 1) (valFrom++, valTo--);
      if (valTo === valFrom + 1 && word(toks[valFrom])) {
        const span = this.declSpan(toks[valFrom]!.value, valFrom);
        if (span) out.push({ ...span, key });
      }
    }
  }

  factoriesAt(i: number): readonly string[] {
    const keys: string[] = [];
    for (const f of this.factories) if (inside(i, f) && !keys.includes(f.key)) keys.push(f.key);
    return keys;
  }

  /** `env.X` and `env["X"]` in a span, and `x.NAME` where `NAME` is a binding. */
  refs({ from, to }: Span, templates: "read" | "skip" = "read"): readonly BindingRef[] {
    const out: BindingRef[] = [];
    for (let i = from; i < to; i++) {
      const t = this.toks[i];
      if (templates === "skip" && t?.kind === "template" && !t.plain) {
        i = this.scopes.match(i - 1);
        continue;
      }
      const indexed = punct(this.toks[i - 1], "[") && punct(this.toks[i + 1], "]") && !punct(this.toks[i - 2], ",", "(", "=", "[");
      const name = word(this.toks[i]) && punct(this.toks[i - 1], ".", "?.") ? this.toks[i]!.value : indexed ? literalOf(this.toks[i]) : null;
      const recv = this.toks[i - 2];
      const upperRecv = word(recv) && /^[A-Z]/.test(recv!.value);
      if (name === null || (!word(recv, "env") && !this.bindings.has(name) && (upperRecv || !BINDING_RE.test(name)))) continue;
      const next = this.toks[indexed ? i + 2 : i + 1];
      out.push({ name, at: i, direct: !punct(next, ".", "?.", "(") });
    }
    return out;
  }

  private unwrapArg({ from, to }: Span): Span {
    for (;;) {
      if (punct(this.toks[from], "(") && punct(this.toks[from + 1], ")") && punct(this.toks[from + 2], "=>")) from += 3;
      else if (punct(this.toks[from], "{") && this.scopes.match(from) === to - 1 && word(this.toks[from + 1], "return")) {
        from += 2;
        to -= punct(this.toks[to - 2], ";") ? 2 : 1;
      } else if (punct(this.toks[from], "(") && this.scopes.match(from) === to - 1) (from++, to--);
      else break;
    }
    if (word(this.toks[from]) && ((to === from + 2 && punct(this.toks[from + 1], "!")) || (to > from + 2 && word(this.toks[from + 1], "as", "satisfies")))) {
      return { from, to: from + 1 };
    }
    return { from, to };
  }

  /**
   * The bindings an `rpcClient` argument names, through one local declaration or destructured name.
   * A template builds a string, so what it reads is not the binding.
   */
  argument(span: Span): readonly BindingRef[] {
    const direct = this.refs(span, "skip");
    if (direct.length > 0) return direct;
    const inner = this.unwrapArg(span);
    const t = this.toks[inner.from];
    if (inner.to !== inner.from + 1 || !word(t)) return [];
    const d = this.scopes.find(t!.value, inner.from);
    const key = d?.path[d.path.length - 1];
    if (d && key && (this.bindings.has(key) || BINDING_RE.test(key))) return [{ name: key, at: d.at, direct: true }];
    return (d?.kind === "const" || d?.kind === "variable") && d.path.length === 0 && d.init ? this.refs(d.init, "skip") : [];
  }

  /** Keys read from the client bag, or `all` when the bag is passed on or indexed by a value. */
  bagReads(): ReadonlySet<string> | "all" {
    const { toks, scopes } = this;
    const keys = new Set<string>();
    const bags = new Set([BAG]);
    const patterns = new Set<number>();
    for (const d of scopes.decls) {
      const at = d.path.indexOf(BAG);
      const init = d.init;
      const whole = init && word(toks[init.to - 1], BAG) && (init.to === init.from + 1 || punct(toks[init.to - 2], ".", "?."));
      if (whole) patterns.add(init.to - 1);
      const path = at >= 0 ? d.path.slice(at + 1) : whole ? d.path : undefined;
      if (!path) continue;
      if (path[0] === null) return "all";
      if (path[0] !== undefined) keys.add(path[0]);
      else (bags.add(d.name), patterns.add(d.at));
    }
    for (let i = 0; i < toks.length; i++) {
      const member = punct(toks[i - 1], ".", "?.");
      if (!word(toks[i]) || patterns.has(i) || !(member ? toks[i]!.value === BAG : bags.has(toks[i]!.value))) continue;
      if (punct(toks[i + 1], ".", "?.") && word(toks[i + 2])) keys.add(toks[i + 2]!.value);
      else if (punct(toks[i + 1], "[") && literalOf(toks[i + 2]) !== null && punct(toks[i + 3], "]")) keys.add(literalOf(toks[i + 2])!);
      else if (member || punct(toks[i + 1], "[", ")")) return "all";
    }
    return keys;
  }
}

/** Reads the source files of one service. */
export function wiredClientsOf(ws: V2Workspace, service: ParsedService): WiredClients {
  // Call positions index into these tokens, so every reader of a file takes the same stream.
  const files = ws.sources.flatMap((s) => (s.service === service && s.toks !== null ? [{ path: s.path, toks: inlineTemplates(s.toks) }] : []));
  const wired = files.some(({ toks }) => {
    const names = aliased(toks, ["createWorker"]);
    return callsOf(toks).some((c) => names.has(c.chain[c.chain.length - 1]!));
  });
  const bindings = bindingsOf(ws, service);
  const selfSrn = `srn:svc:${service.name}`;
  const used = new Set<string>();
  const calls: WiredCall[] = [];
  const factories: WiredFactoryBinding[] = [];
  for (const { toks, path } of files) {
    const rpcNames = aliased(toks, RPC_CLIENTS);
    const rpc = callsOf(toks).filter((c) => rpcNames.has(c.chain[c.chain.length - 1]!));
    if (!wired && rpc.length === 0) continue;
    const file = new WorkerFile(toks, bindings);
    for (const c of rpc) {
      const [first] = file.scopes.parts(c.at, c.at + c.args.length);
      const enclosing = file.factoriesAt(c.at);
      for (const ref of first ? file.argument(first) : []) {
        for (const to of resolveTargets(bindings, service, ref.name, ref.direct)) {
          if (to !== selfSrn) {
            calls.push({ to, via: "binding", file: path, line: c.line });
            if (enclosing.length === 0) used.add(to);
          }
          if (wired) {
            for (const factory of enclosing) factories.push({ factory, binding: ref.name, to, file: path, line: c.line });
          }
        }
      }
    }
    if (!wired) continue;
    for (const ref of file.refs({ from: 0, to: toks.length })) {
      if (file.factoriesAt(ref.at).length > 0) continue;
      for (const to of resolveTargets(bindings, service, ref.name, false)) if (to !== selfSrn) used.add(to);
    }
    const reads = file.bagReads();
    for (const c of service.clients) if (reads === "all" || reads.has(c.key)) used.add(c.to);
  }
  return { wired, used, calls, factories };
}
