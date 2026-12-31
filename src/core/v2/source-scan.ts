/** What a Worker's source calls through Hera: the client bag of `createWorker` and `rpcClient(env.X)`. */

import { literalOf, type LexTok } from "../parse/lex";
import { logicalWranglerName } from "../parse/wrangler-facts";
import type { ParsedClient, ParsedService, SourceUnit, V2Workspace } from "./ir";
import { Scopes, type Span } from "./scopes";
import { callsOf, importsOf } from "./tokens";

export interface WiredCall {
  /** The service's SRN, or `env.<BINDING>` when neither the Worker config nor a declared client names it. */
  readonly to: string;
  readonly via: "binding";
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
}

const RPC_CLIENTS = ["rpcClient", "httpRpcClient"];
const BAG = "clients";
/** A name in capitals is read as a binding whatever object it is read from. */
const BINDING_RE = /^[A-Z][A-Z0-9_]*$/;

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));
const inside = (i: number, span: Span): boolean => i >= span.from && i < span.to;
const flat = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Bound services by binding name. `null` is a Durable Object, whose owner the ownership gate judges, or the service itself. */
function bindingsOf(ws: V2Workspace, service: ParsedService): ReadonlyMap<string, string | null> {
  const out = new Map<string, string | null>(service.durableObjects.map((d) => [d.binding, null]));
  for (const { service: owner, caller, config } of ws.infra) {
    if (owner !== service) continue;
    for (const scope of config.scopes) {
      for (const b of scope.services) {
        const target = logicalWranglerName(b.service, config.envKeys);
        out.set(b.binding, target === caller ? null : `srn:svc:${target}`);
      }
      for (const d of scope.durable_objects) out.set(d.name, null);
    }
  }
  return out;
}

/** The declared client a binding is named after: by its key, or by the service it calls. */
function namedClient(service: ParsedService, binding: string): ParsedClient | undefined {
  const name = flat(binding);
  return service.clients.find((c) => flat(c.key) === name || flat(c.to.replace(/^srn:(?:svc|door):/, "").split("/")[0]!) === name);
}

interface BindingRef {
  readonly name: string;
  readonly at: number;
  /** Is the binding itself the value, and not an object looked up in it? */
  readonly direct: boolean;
}

class WorkerFile {
  readonly scopes: Scopes;
  /** `clients: { key: (env) => ... }`: each factory, by its client's key. */
  readonly factories: readonly (Span & { readonly key: string })[];

  constructor(readonly toks: readonly LexTok[], private readonly bindings: ReadonlyMap<string, string | null>) {
    this.scopes = new Scopes(toks);
    this.factories = toks.flatMap((t, i) => {
      if (!word(t, BAG) || !punct(toks[i + 1], ":", "=") || !punct(toks[i + 2], "{")) return [];
      return this.scopes.parts(i + 3, this.scopes.match(i + 2)).flatMap((part) => {
        const key = word(toks[part.from]) ? toks[part.from]!.value : literalOf(toks[part.from]);
        return key !== null && part.to > part.from + 1 ? [{ ...part, key }] : [];
      });
    });
  }

  factoryAt(i: number): string | undefined {
    return this.factories.find((f) => inside(i, f))?.key;
  }

  /** `env.X` and `env["X"]` in a span, and `x.NAME` where `NAME` is a binding. */
  refs({ from, to }: Span): readonly BindingRef[] {
    const out: BindingRef[] = [];
    for (let i = from; i < to; i++) {
      const indexed = punct(this.toks[i - 1], "[") && punct(this.toks[i + 1], "]") && !punct(this.toks[i - 2], ",", "(", "=", "[");
      const name = word(this.toks[i]) && punct(this.toks[i - 1], ".", "?.") ? this.toks[i]!.value : indexed ? literalOf(this.toks[i]) : null;
      if (name === null || (!word(this.toks[i - 2], "env") && !this.bindings.has(name) && !BINDING_RE.test(name))) continue;
      const next = this.toks[indexed ? i + 2 : i + 1];
      out.push({ name, at: i, direct: !punct(next, ".", "?.", "(") });
    }
    return out;
  }

  /** The bindings an `rpcClient` argument names, through one `const` or destructured name. */
  argument(span: Span): readonly BindingRef[] {
    const direct = this.refs(span);
    const t = this.toks[span.from];
    if (direct.length > 0 || span.to !== span.from + 1 || !word(t)) return direct;
    const d = this.scopes.find(t!.value, span.from);
    const key = d?.path[d.path.length - 1];
    if (d && key && (this.bindings.has(key) || BINDING_RE.test(key))) return [{ name: key, at: d.at, direct: true }];
    return d?.kind === "const" && d.path.length === 0 && d.init ? this.refs(d.init) : [];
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
      else {
        bags.add(d.name);
        patterns.add(d.at);
      }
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
  const files = ws.sources.filter((s): s is SourceUnit & { toks: readonly LexTok[] } => s.service === service && s.toks !== null);
  const wired = files.some((f) => callsOf(f.toks).some((c) => c.chain[c.chain.length - 1] === "createWorker"));
  const bindings = bindingsOf(ws, service);
  const used = new Set<string>();
  const calls: WiredCall[] = [];
  for (const { toks, path } of files) {
    const rpcNames = new Set([
      ...RPC_CLIENTS,
      ...importsOf(toks).flatMap((i) => (RPC_CLIENTS.includes(i.names[0] ?? "") ? i.names : [])),
    ]);
    const rpc = callsOf(toks).filter((c) => rpcNames.has(c.chain[c.chain.length - 1]!));
    if (!wired && rpc.length === 0) continue;
    const file = new WorkerFile(toks, bindings);
    for (const c of rpc) {
      const [first] = file.scopes.parts(c.at, c.at + c.args.length);
      for (const ref of first ? file.argument(first) : []) {
        const bound = bindings.get(ref.name);
        if (bound === null) continue;
        const factory = file.factoryAt(c.at);
        const client = service.clients.find((x) => x.key === factory) ?? namedClient(service, ref.name);
        const to = bound ?? client?.to ?? (ref.direct ? `env.${ref.name}` : undefined);
        if (to === undefined) continue;
        calls.push({ to, via: "binding", file: path, line: c.line });
        if (factory === undefined) used.add(to);
      }
    }
    if (!wired) continue;
    for (const ref of file.refs({ from: 0, to: toks.length })) {
      const to = bindings.get(ref.name) ?? namedClient(service, ref.name)?.to;
      if (to !== undefined && file.factoryAt(ref.at) === undefined) used.add(to);
    }
    const reads = file.bagReads();
    for (const c of service.clients) if (reads === "all" || reads.has(c.key)) used.add(c.to);
  }
  return { wired, used, calls };
}
