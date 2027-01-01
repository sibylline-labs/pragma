import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo, type V2FindingSlug } from "../src/core/browser";
import { FINANCE_ESTATE, financeWith } from "./support/finance-estate";

type Changes = Parameters<typeof financeWith>[0];
const errorsOf = (res: ReturnType<typeof verifyVirtualRepo>) =>
  [...new Set(res.errors.map((f) => `${f.service}:${f.slug}`))].sort();
const errors = (changes: Changes) => errorsOf(verifyVirtualRepo(financeWith(changes)));
const widened = (changes: Changes) =>
  verifyVirtualRepo(financeWith(changes), { base: FINANCE_ESTATE }).errors.map((f) => `${f.slug}: ${f.message.replace(/^door '[^']+' dropped /, "")}`);

const LEDGER = "apps/ledger/pragma.ts";
const SRC = "apps/ledger/src/store.ts";
const sink = (sinkName: string, field: string) =>
  `export const f = (c: Card) =>\n  ${sinkName}.set(\n    { id: 1,\n      v: c.${field} });`;
const ADAPTER = "apps/errands/src/adapters/checkout.ts";

describe("shipped finance pack", () => {
  // admits: integration: the control for every case below; the pack must resolve with no host-supplied packs
  test("an estate that lists FinancePropertyPack resolves it and is clean", () => {
    const res = verifyVirtualRepo(FINANCE_ESTATE);
    expect(res.findings).toEqual([]);
    expect(res.errors).toEqual([]);
  });

  // admits: algorithmic: value-conservation is owed once per owned object, and a vault owes it too
  test("both money archetypes owe a value-conservation obligation", () => {
    expect(verifyVirtualRepo(FINANCE_ESTATE).obligations.map((o) => `${o.service}:${o.kind}:${o.subject}`)).toEqual([
      "pay-ledger:value-conservation:Payment",
      "pay-vault:value-conservation:Card",
    ]);
  });

  const cases: readonly (readonly [string, Changes, readonly `${string}:${V2FindingSlug}`[]])[] = [
    ["authority: money door declares open", { [LEDGER]: [["guards: [", 'open: { because: "legacy" }, guards: [']] }, ["pay-ledger:finance-money-door-open"]],
    ["authority: money door takes no verified mandate", { [LEDGER]: [["#verified", "#raw"]] }, ["pay-ledger:finance-mandate-required"]],
    ["authority: money door declares no mandate scope", { [LEDGER]: [[/mandateScope: \{[^}]*\},/.exec(FINANCE_ESTATE[LEDGER]!)![0], ""]] }, ["pay-ledger:finance-mandate-required"]],
    ["custody: pci object owned by a FinancialWorker", { [LEDGER]: [["[Payment]", "[Payment, Card]"]] }, ["pay-ledger:arch-ownership-violation", "pay-ledger:custody-scope-violation", "pay-vault:arch-ownership-conflict"]],
    ["custody: cookie key in the vault", { "apps/vault/pragma.ts": [['custody: ["secret"]', 'custody: ["cookie"]']] }, ["pay-vault:custody-scope-violation"]],
    ["custody: card field in a multi-line Logfire span", { [SRC]: sink("LogfireSpan", "pan") }, ["pay-ledger:custody-sink-violation"]],
    ["custody: cvv in a Demeter write", { [SRC]: sink("Demeter", "cvv") }, ["pay-ledger:custody-sink-violation"]],
    ["custody: cookie in an LLM prompt", { [SRC]: sink("LlmPrompt", "cookie") }, ["pay-ledger:custody-sink-violation"]],
    ["custody: secret in a bus envelope", { [SRC]: sink("BusEnvelope", "secret") }, ["pay-ledger:custody-sink-violation"]],
    ["custody: card field in a sink call inside a template", { [SRC]: "export const f = (c: Card) => `row ${LogfireSpan.set({ v: c.pan })}`;" }, ["pay-ledger:custody-sink-violation"]],
    ["custody: card field in the vault's own sink call", { "apps/vault/src/seal.ts": sink("LogfireSpan", "pan") }, ["pay-vault:custody-sink-violation"]],
    ["zone: adapter emits a minted state", { [ADAPTER]: 'emitState("srn:obj:errands/offer#priced", {});' }, ["errands:zone-emit-disallowed"]],
    ["zone: adapter mints", { [ADAPTER]: 'export const m = verifier({ to: "srn:obj:payments/payment#settled" });' }, ["errands:arch-ownership-violation", "errands:zone-mint-forbidden"]],
    ["zone: adapter declares a client", { [ADAPTER]: 'export const c = defineClient({ to: "srn:res:x/service/y" });' }, ["errands:zone-client-forbidden"]],
    ["zone: adapter imports defineTransition", { [ADAPTER]: 'import { defineTransition } from "@sibylline-labs/pragma";' }, ["errands:zone-import-forbidden"]],
    ["zone: nested pragma.ts declares a service", { "apps/errands/src/adapters/deep/pragma.ts": 'export default defineService("sneaky", { archetype: FinancialWorker });' }, ["errand-adapters:zone-declaration-forbidden", "sneaky:arch-tenant-required"]],
  ];
  // admits: algorithmic: each row pins one authority, custody or zone failure across cascading pack archetypes, the token-level sink guard and the zone walker
  test.each(cases)("%s", (_name, changes, expected) => {
    expect(errors(changes)).toEqual([...expected].sort());
  });

  // admits: algorithmic: a field named in no sink call, and an unrelated sink, must stay green
  test("a custody field outside a sink, and a sink with no custody field, stay green", () => {
    expect(errors({ [SRC]: "export const a = (c: Card) => ({ pan: c.pan });\nexport const b = (id: string) => LogfireSpan.set({ id });" })).toEqual([]);
  });

  const allowed: readonly (readonly [V2FindingSlug, Changes])[] = [
    ["finance-money-door-open", { [LEDGER]: [["    charge:", "    // @pragma-allow finance-money-door-open: legacy\n    charge:"], ["guards: [", 'open: { because: "x" }, guards: [']] }],
    ["custody-sink-violation", { [SRC]: sink("LogfireSpan", "pan").replace("  LogfireSpan", "  // @pragma-allow custody-sink-violation: debugging\n  LogfireSpan") }],
    ["zone-emit-disallowed", { [ADAPTER]: '// @pragma-allow zone-emit-disallowed: spike\nemitState("srn:obj:errands/offer#priced", {});' }],
  ];
  // admits: algorithmic: the safety claim of deny is that no @pragma-allow can quiet a finance finding, whichever pass reports it
  test.each(allowed)("// @pragma-allow is refused for %s", (slug, changes) => {
    const res = verifyVirtualRepo(financeWith(changes));
    expect(res.errors.map((f) => f.slug)).toContain(slug);
    expect(res.warnings).toEqual([]);
    expect(res.overrides).toEqual([expect.objectContaining({ slug, honoured: false })]);
  });

  describe("authority never widens between base and head", () => {
    // admits: algorithmic: the lattice check is the PR-diff authority guarantee; each way to widen must be named, each way to tighten must pass
    test("dropped predicate, relaxed directRootOnly and a removed scope are errors", () => {
      expect(widened({ [LEDGER]: [['"amount<=cap", ', ""]] })).toEqual(["finance-authority-widened: predicate 'amount<=cap' from its mandate scope"]);
      expect(widened({ [LEDGER]: [["directRootOnly: true", "directRootOnly: false"]] })).toEqual(["finance-authority-widened: directRootOnly from its mandate scope"]);
      expect(widened({ [LEDGER]: [[/\s*mandateScope: \{[^}]*\},/.exec(FINANCE_ESTATE[LEDGER]!)![0], ""]] }).sort()).toContain("finance-authority-widened: the whole scope from its mandate scope");
    });

    // admits: algorithmic: the control for the row above, so a guard that fires on every diff cannot pass
    test("adding a predicate is green", () => {
      expect(widened({ [LEDGER]: [['"currency=usd"', '"currency=usd", "merchant=allowed"']] })).toEqual([]);
    });
  });
});
