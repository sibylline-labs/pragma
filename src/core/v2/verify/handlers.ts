/** G-Entrypoint and G-Authority: the methods a service's RPC classes expose, compared with its doors. */

import { HandlerScan, type HandlerClass, type HandlerMethod } from "../handler-classes";
import type { ParsedDoor } from "../ir";
import { Modules } from "../modules";
import { openInputs } from "../schema-shape";
import type { ServiceFacts, VerifyContext } from "./context";

const camel = (s: string): string => s.replace(/[-_.]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());
/** The key and the last segment of the SRN both name a door, so `write-reconcile-key` is `writeReconcileKey`. */
const namesOf = (d: ParsedDoor): readonly string[] => [d.key, camel(d.door.slice(d.door.lastIndexOf("/") + 1))];
const isBinding = (d: ParsedDoor): boolean => d.exposure === undefined || d.exposure === "binding";
/** Is this a door of the class itself? One with no `entrypoint` selects the default export. */
const selects = (d: ParsedDoor, c: HandlerClass): boolean => c.exportedAs.has(d.entrypoint ?? "default");

class Coverage {
  private readonly doors: readonly ParsedDoor[];

  constructor({ service }: ServiceFacts, private readonly classes: readonly HandlerClass[]) {
    this.doors = service.doors.filter(isBinding);
  }

  /** Doors that stand for the whole class: they name it and list no methods. */
  whole(c: HandlerClass): readonly ParsedDoor[] {
    return this.doors.filter((d) => d.entrypoint !== undefined && !d.methods && selects(d, c));
  }

  listing(c: HandlerClass): readonly ParsedDoor[] {
    return this.doors.filter((d) => d.methods && selects(d, c));
  }

  doorsOf(c: HandlerClass, method: string): readonly ParsedDoor[] {
    return this.doors.filter((d) => {
      if (d.entrypoint !== undefined) return selects(d, c) && (!d.methods || d.methods.includes(method));
      return (d.methods ?? namesOf(d)).includes(method) && !this.shared(c, method);
    });
  }

  /** Two entrypoint classes expose the method, so a door without `entrypoint` does not say which one it means. */
  shared(c: HandlerClass, method: string): boolean {
    return c.kind === "entrypoint" && this.classes.some((o) => o !== c && o.kind === "entrypoint" && o.methods.some((m) => m.name === method));
  }
}

function verifyMethods(ctx: VerifyContext, facts: ServiceFacts, c: HandlerClass, coverage: Coverage): void {
  const { service, archetype, mode } = facts;
  const listing = coverage.listing(c);
  // Only its owner may bind a declared Durable Object, so its methods are internal unless a door lists them.
  const internal = c.kind === "durable-object" && service.durableObjects.some((d) => c.exportedAs.has(d.className));
  const required = archetype?.graph?.handlerMethods === "declared" && !internal;
  if (!required && listing.length === 0) return;
  const base = { gate: "G-Entrypoint", slug: "arch-method-undeclared", service: service.name } as const;

  for (const m of c.methods) {
    if (coverage.doorsOf(c, m.name).length > 0) continue;
    const why = coverage.shared(c, m.name) ? "no door with its `entrypoint` covers it, and another entrypoint has a method of that name" : "no door covers it";
    ctx.emit({ ...base, symbol: `${c.name}.${m.name}`, message: `a holder of a '${service.name}' binding can call '${c.name}.${m.name}', but ${why}` }, { file: m.file.path, line: m.line }, mode);
  }
  const [whole] = coverage.whole(c);
  if (whole && required && c.methods.length > 1) {
    ctx.warn({ ...base, symbol: c.name, message: `'${whole.door}' stands for every method of '${c.name}' (${c.methods.map((m) => m.name).join(", ")}); list them in its \`methods\` so a new one is refused` }, whole);
  }
  if (!c.complete) return;
  for (const d of listing) {
    for (const name of d.methods!.filter((n) => !c.methods.some((m) => m.name === n))) {
      ctx.emit({
        gate: "G-Entrypoint", slug: "arch-declaration-stale", service: service.name, symbol: d.key,
        message: `'${d.door}' lists method '${name}', which '${c.name}' does not have`,
      }, d, mode);
    }
  }
}

function verifyMoneyInput(ctx: VerifyContext, { service }: ServiceFacts, m: HandlerMethod, door: ParsedDoor, modules: Modules): void {
  for (const line of openInputs(modules, m)) {
    ctx.emit({
      gate: "G-Authority", slug: "finance-money-input-open", service: service.name, symbol: door.key,
      message: `money door '${door.door}' decodes '${m.name}' with an open struct, which drops an undeclared key without an error`,
    }, { file: m.file.path, line }, "deny");
  }
}

export function verifyHandlers(ctx: VerifyContext): void {
  const modules = new Modules(ctx.ws.sources);
  const scan = new HandlerScan(ctx.ws, modules);
  for (const facts of ctx.services) {
    const { service, archetype } = facts;
    const rules = archetype?.graph;
    const closedInput = rules?.moneyDoor?.closedInput === true;
    // Nothing else is scanned: most services neither ask for the check nor list a method.
    if (service.planned !== undefined || (!closedInput && rules?.handlerMethods === undefined && !service.doors.some((d) => d.methods))) continue;
    const classes = scan.of(service);
    const coverage = new Coverage(facts, classes);
    for (const c of classes) {
      verifyMethods(ctx, facts, c, coverage);
      // The Durable Object behind a money door is called only by the entrypoint that already refused the key.
      if (!closedInput || c.kind === "durable-object") continue;
      for (const m of c.methods) for (const d of coverage.doorsOf(c, m.name)) if (d.money) verifyMoneyInput(ctx, facts, m, d, modules);
    }
  }
}
