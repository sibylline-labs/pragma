import { describe, expect, test } from "bun:test";
import { verifyVirtualRepo, type V2FindingSlug } from "../src/core/browser";
import { financeWith } from "./support/finance-estate";

type Changes = Parameters<typeof financeWith>[0];
const LEDGER = "apps/ledger/pragma.ts";
const EXECUTE = "apps/ledger/src/execute.ts";
const LINKS = "apps/ledger/src/links.ts";
const slugs = (changes: Changes, opts: Parameters<typeof verifyVirtualRepo>[1] = {}) =>
  [...new Set(verifyVirtualRepo(financeWith(changes), opts).errors.map((f) => f.slug))].sort();
const pay = (body: string, sig = 'hold: Minted<SpendHold, "reserved">') =>
  `export async function charge(${sig}) {\n  await writeReconcileKey(hold.key);\n  ${body}\n}\n`;

describe("payment value is conserved", () => {
  const red: readonly (readonly [string, Changes, readonly V2FindingSlug[]])[] = [
    ["a retried payment rail", { [LEDGER]: [["maxRetries: 0", "maxRetries: 3"]] }, ["finance-retry-forbidden"]],
    ["an omitted retry limit", { [LEDGER]: [["maxRetries: 0, ", ""]] }, ["finance-retry-forbidden"]],
    ["an amount read from an unreserved state", { [LEDGER]: [["payment#reserved", "payment#raw"]] }, ["finance-amount-contract-missing"]],
    ["an omitted amountFrom", { [LEDGER]: [[', amountFrom: "srn:obj:payments/payment#reserved"', ""]] }, ["finance-amount-contract-missing"]],
    ["a rail called before its reconcile key", { [EXECUTE]: [["  await writeReconcileKey(hold.key);\n  return executePaymentRail({ amountMinor: hold.amountMinor });", "  const r = executePaymentRail({ amountMinor: hold.amountMinor });\n  await writeReconcileKey(hold.key);\n  return r;"]] }, ["arch-order-violated"]],
    ["a rail called with no reconcile key", { [EXECUTE]: pay("return executePaymentRail({ amountMinor: hold.amountMinor });").replace("  await writeReconcileKey(hold.key);\n", "") }, ["arch-order-violated"]],
    ["a reconcile key written only in a branch", { [EXECUTE]: [["await writeReconcileKey(hold.key);", "if (hold.key) { await writeReconcileKey(hold.key); }"]] }, ["arch-order-violated"]],
    ["a literal amount", { [EXECUTE]: pay("return executePaymentRail({ amountMinor: 100 });") }, ["finance-amount-unminted"]],
    ["a recomputed amount", { [EXECUTE]: pay("return executePaymentRail({ amountMinor: hold.amountMinor * 2 });") }, ["finance-amount-unminted"]],
    ["an amount from an unbranded parameter", { [EXECUTE]: pay("return executePaymentRail({ amountMinor: hold.amountMinor });", "hold: SpendHold") }, ["finance-amount-unminted"]],
    ["an amount from an untyped local", { [EXECUTE]: pay("const raw = await load(hold.key);\n  return executePaymentRail({ amountMinor: raw.amountMinor });") }, ["finance-amount-unminted"]],
    ["a spread amount", { [EXECUTE]: pay("return executePaymentRail({ ...hold });") }, ["finance-amount-unminted"]],
    ["a rail call with no argument", { [EXECUTE]: pay("return executePaymentRail();") }, ["finance-amount-unminted"]],
    ["a forged `as Minted` cast", { [EXECUTE]: pay("return executePaymentRail({ amountMinor: raw.amountMinor });", "raw: SpendHold").replace("writeReconcileKey(hold.key)", "writeReconcileKey(raw.key)") + 'export const forge = (raw: SpendHold) => raw as Minted<SpendHold, "reserved">;\n' }, ["finance-amount-unminted"]],
    ["a forged angle-bracket cast", { [EXECUTE]: pay("return 1;") + 'export const forge = (raw: SpendHold) => <Minted<SpendHold, "reserved">>raw;\n' }, ["finance-amount-unminted"]],
    ["a forged cast through unknown", { [EXECUTE]: pay("return 1;") + 'export const forge = (raw: SpendHold) => raw as unknown as Minted<SpendHold, "reserved">;\n' }, ["finance-amount-unminted"]],
  ];
  // admits: algorithmic: each row breaks one payment-value rule across declaration and source files; no single type or lint sees both
  test.each(red)("red: %s", (_name, changes, expected) => {
    expect(slugs(changes)).toEqual([...expected].sort());
  });

  // admits: algorithmic: the greens keep the rule from collapsing into "ban every Minted mention"
  test("green: minted types in signatures, generics and a satisfied order stay clean", () => {
    expect(slugs({ [EXECUTE]: pay("return executePaymentRail({ amountMinor: hold.amountMinor });") + 'export const keep: Array<Minted<SpendHold, "reserved">> = [];\nexport const view = (x: unknown) => x as unknown;\n' })).toEqual([]);
  });

  // admits: algorithmic: deny is the safety claim; an override comment must neither quiet nor downgrade the finding
  test("// @pragma-allow cannot quiet an unminted amount", () => {
    const res = verifyVirtualRepo(financeWith({ [EXECUTE]: pay("// @pragma-allow finance-amount-unminted: hotfix\n  return executePaymentRail({ amountMinor: 100 });") }));
    expect(res.errors.map((f) => f.slug)).toEqual(["finance-amount-unminted"]);
    expect(res.overrides).toEqual([expect.objectContaining({ slug: "finance-amount-unminted", honoured: false })]);
  });

  // admits: algorithmic: value-conservation is owed once per owned object whatever the number of money doors
  test("value-conservation is emitted per owned object, not per money door", () => {
    const extraDoor = `\n    refund: defineDoor({ door: "srn:door:pay-ledger/refund", money: true, accepts: ["srn:obj:payments/mandate#verified"], guards: ["payments:refund"], mandateScope: { family: "payments", predicates: ["amount<=cap"], directRootOnly: true } }),`;
    const ids = (changes: Changes) => verifyVirtualRepo(financeWith(changes)).obligations.filter((o) => o.kind === "value-conservation").map((o) => `${o.service}:${o.subject}`);
    expect(ids({})).toEqual(["pay-ledger:Payment", "pay-vault:Card"]);
    expect(ids({ [LEDGER]: [["  doors: {", `  doors: {${extraDoor}`]] })).toEqual(["pay-ledger:Payment", "pay-vault:Card"]);
  });
});

describe("HAL links match their doors", () => {
  const red: readonly (readonly [string, Changes, V2FindingSlug])[] = [
    ["a link to an undeclared door", { [LINKS]: [["pay-ledger/charge", "pay-ledger/ghost"]] }, "finance-hal-door-missing"],
    ["a link without the mandate guard", { [LINKS]: [[', "mandate:payments"', ""]] }, "finance-hal-guard-missing"],
    ["a link without the door guard", { [LINKS]: [['"payments:charge", ', ""]] }, "finance-hal-guard-missing"],
    ["a link with no guards", { [LINKS]: [['"payments:charge", "mandate:payments"', ""]] }, "finance-hal-guard-missing"],
  ];
  // admits: algorithmic: the hydrator lives in a different file from the door it links to
  test.each(red)("red: %s", (_name, changes, slug) => {
    expect(slugs(changes)).toEqual([slug]);
  });

  // admits: algorithmic: a link may require more than its door does; only omission is an error
  test("green: a link that requires extra guards stays clean", () => {
    expect(slugs({ [LINKS]: [['"mandate:payments"', '"mandate:payments", "kyc:verified"']] })).toEqual([]);
  });
});

describe("a stale on-chain anchor freezes the worker", () => {
  const SRN = "srn:res:chain/base/escrow";
  const PROBE = `eth_call:base:0x${"ab".repeat(20)}:0x70a08231`;
  const anchor = (probe = PROBE, onStale = "freeze") =>
    ({ [LEDGER]: [['guards: ["payments:charge"],', `guards: ["payments:charge"], anchor: { srn: "${SRN}", probe: "${probe}", ttlSeconds: 300, onStale: "${onStale}" },`]] }) as Changes;
  const seen = Date.parse("2026-12-28T18:00:00Z");
  const obs = (a: object[]) => ({ anchors: a, service_envs: {} }) as never;
  const at = (ageSeconds: number, extra: object = {}) =>
    ({ observations: obs([{ srn: SRN, observed: true, observed_at: "2026-12-28T18:00:00Z", ...extra }]), nowMs: seen + ageSeconds * 1000 });

  // admits: algorithmic: freshness is a join of a declared anchor and a separate observation file, judged at a clock
  test("fresh passes, expired and unobserved freeze, the TTL boundary is exact", () => {
    expect(slugs(anchor(), at(0))).toEqual([]);
    expect(slugs(anchor(), at(300))).toEqual([]);
    expect(slugs(anchor(), at(301))).toEqual(["finance-anchor-frozen"]);
    expect(slugs(anchor(), { observations: obs([]), nowMs: seen })).toEqual(["finance-anchor-frozen"]);
    expect(slugs(anchor(), at(0, { stale: true }))).toEqual(["finance-anchor-frozen"]);
    expect(slugs(anchor(), at(0, { observed: false }))).toEqual(["finance-anchor-frozen"]);
  });

  // admits: algorithmic: freeze is opt-in per anchor and judged only when observations are supplied
  test("an anchor that does not freeze, or no observations, never blocks", () => {
    expect(slugs(anchor(PROBE, "warn"), at(10_000))).toEqual([]);
    expect(slugs(anchor(), {})).toEqual([]);
  });

  // admits: boundary-io: a malformed eth_call probe is refused before freshness is judged
  test("a malformed eth_call probe is rejected", () => {
    expect(slugs(anchor("eth_call:base:0x1234:0x70a08231"), at(0))).toEqual(["anchor-probe-invalid"]);
  });
});
