/**
 * Can a `createWorker` handler outside a queue door reach one client? Fails closed: a handler is
 * cleared only when every use of its context visibly stays off that client.
 */

import { literalOf, type LexTok } from "../parse/lex";
import type { ParsedService, SourceUnit, V2Workspace } from "./ir";
import { inlineTemplates } from "./named-calls";
import { Scopes, type Decl, type Span } from "./scopes";
import { callsOf, importsOf } from "./tokens";

const BAG = "clients";

const punct = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "punct" && values.includes(t.value);
const word = (t: LexTok | undefined, ...values: string[]): boolean => t?.kind === "ident" && (values.length === 0 || values.includes(t.value));

class HandlerFile {
  private readonly scopes: Scopes;

  constructor(private readonly toks: readonly LexTok[], private readonly client: string) {
    this.scopes = new Scopes(toks);
  }

  /** `createWorker<Env>()(service, handlers, options)`: `at` is the `)` of the empty first call. */
  reachedFrom(at: number, queueDoors: ReadonlySet<string>): boolean {
    const open = at + 1;
    if (!punct(this.toks[at], ")") || !punct(this.toks[open], "(")) return true;
    const map = this.scopes.parts(open + 1, this.scopes.match(open))[1];
    return !map || this.entries(map, queueDoors, true);
  }

  /** An inline object of handlers. A door's entry may itself be a map of its methods. */
  private entries({ from, to }: Span, skip: ReadonlySet<string>, nested: boolean): boolean {
    if (!punct(this.toks[from], "{") || this.scopes.match(from) !== to - 1) return true;
    return this.scopes.parts(from + 1, to - 1).some((part) => {
      let at = part.from;
      if (word(this.toks[at], "async") && !punct(this.toks[at + 1], "(", ":")) at++;
      if (punct(this.toks[at], "*")) at++;
      const key = word(this.toks[at]) ? this.toks[at]!.value : literalOf(this.toks[at]);
      if (key === null) return true;
      if (skip.has(key)) return false;
      if (punct(this.toks[at + 1], "(")) return this.body(at + 1, part.to);
      return !punct(this.toks[at + 1], ":") || this.value({ from: at + 2, to: part.to }, nested);
    });
  }

  private value({ from, to }: Span, nested: boolean): boolean {
    while (punct(this.toks[from], "(")) {
      const close = this.scopes.match(from);
      if (close !== to - 1 && !word(this.toks[close + 1], "as", "satisfies")) break;
      (from++, to = close);
    }
    if (punct(this.toks[from], "{")) return !nested || this.entries({ from, to }, new Set(), false);
    if (word(this.toks[from], "async")) from++;
    if (word(this.toks[from], "function")) {
      from++;
      while (from < to && !punct(this.toks[from], "(")) from++;
    }
    if (punct(this.toks[from], "(")) return this.body(from, to);
    return !(word(this.toks[from]) && punct(this.toks[from + 1], "=>")) || this.uses(from, from + 2, to);
  }

  /** A function whose parameter list opens at `open` and which ends at `to`. */
  private body(open: number, to: number): boolean {
    const close = this.scopes.match(open);
    if (!punct(this.toks[close + 1], "=>", ":", "{")) return true;
    return close > open + 1 && this.uses(open + 1, close + 1, to);
  }

  /** Does the body from `from` reach the client through the first parameter, which starts at `param`? */
  private uses(param: number, from: number, to: number): boolean {
    return this.scopes.decls.filter((d) => d.kind === "param" && d.target === param).some((d) => this.reaches(d, from, to));
  }

  private reaches(d: Decl, from: number, to: number): boolean {
    if (d.path.includes(null)) return true;
    const [first, second] = d.path;
    if (first !== undefined && first !== BAG) return false;
    if (second !== undefined) return second === this.client;
    for (let i = from; i < to; i++) {
      if (!word(this.toks[i], d.name) || punct(this.toks[i - 1], ".", "?.") || this.scopes.find(d.name, i) !== d) continue;
      let member = this.member(i + 1);
      if (first === undefined && member !== null) {
        if (member.name !== BAG) continue;
        member = this.member(member.next);
      }
      if (member === null || member.name === this.client) return true;
    }
    return false;
  }

  /** `.name`, `?.name` or `["name"]` at `i`, or null when no static member is read. */
  private member(i: number): { readonly name: string; readonly next: number } | null {
    if (punct(this.toks[i], "!")) i++;
    const dotted = punct(this.toks[i], ".", "?.");
    if (dotted && word(this.toks[i + 1])) return { name: this.toks[i + 1]!.value, next: i + 2 };
    if (dotted) i++;
    const name = punct(this.toks[i], "[") && punct(this.toks[i + 2], "]") ? literalOf(this.toks[i + 1]) : null;
    return name === null ? null : { name, next: i + 3 };
  }
}

/** False when the service has no `createWorker`, which leaves the declaration as the only evidence. */
export function reachedOutsideQueueDoors(ws: V2Workspace, service: ParsedService, client: string): boolean {
  const queueDoors = new Set(service.doors.filter((d) => d.exposure === "queue").map((d) => d.key));
  const files = ws.sources.filter((s): s is SourceUnit & { toks: readonly LexTok[] } => s.service === service && s.toks !== null);
  return files.some((unit) => {
    const toks = inlineTemplates(unit.toks);
    const names = new Set(["createWorker", ...importsOf(toks).flatMap((i) => (i.names[0] === "createWorker" ? i.names : []))]);
    const calls = callsOf(toks).filter((c) => names.has(c.chain[c.chain.length - 1]!));
    if (calls.length === 0) return false;
    const file = new HandlerFile(toks, client);
    return calls.some((c) => file.reachedFrom(c.at, queueDoors));
  });
}
