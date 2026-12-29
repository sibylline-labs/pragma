/** A small payments repository that adopts the finance pack and passes every gate. */

import { applyChanges } from "./acme-estate";

const durable = (cls: string, extra = "") =>
  `durableObjects: [defineDurableObject({ binding: "${cls}", className: "${cls}", jurisdiction: "us"${extra} })]`;

const MONEY_DOOR = (extra = "") => `
    charge: defineDoor({
      door: "srn:door:pay-ledger/charge", money: true,
      accepts: ["srn:obj:payments/mandate#verified"],
      guards: ["payments:charge"],
      mandateScope: { family: "payments", predicates: ["amount<=cap", "currency=usd"], directRootOnly: true${extra} },
    }),`;

export const FINANCE_ESTATE: Readonly<Record<string, string>> = {
  "pragma.ts": `
export const Payment = defineObject({ id: "srn:obj:payments/payment", domain: "payments", states: { raw: "entry", reserved: "minted", settled: "minted" } });
export const Card = defineObject({ id: "srn:obj:vault/card", domain: "vault", states: { raw: "entry", vaulted: "minted" }, custody: ["pci"] });
export default defineEstate({ name: "fluid", packs: [ArchPropertyPack, FinancePropertyPack] });
`,
  "apps/ledger/pragma.ts": `
export default defineService("pay-ledger", {
  archetype: FinancialWorker,
  tenant: OrgTenant,
  owns: { objects: [Payment], ${durable("LedgerTenant")} },
  doors: {${MONEY_DOOR()}
  },
  clients: {
    rail: defineClient({ to: "srn:res:payments/service/rail", via: "https", paymentRail: true, maxRetries: 0, amountFrom: "srn:obj:payments/payment#reserved" }),
  },
});
`,
  "apps/ledger/src/execute.ts": `
export async function charge(hold: Minted<SpendHold, "reserved">) {
  await writeReconcileKey(hold.key);
  return executePaymentRail({ amountMinor: hold.amountMinor });
}
`,
  "apps/ledger/src/links.ts": `
export const LedgerLinks = defineHalHydrator({
  name: "LedgerLinks",
  candidates: [{ rel: "charge", door: "srn:door:pay-ledger/charge", requiredGuards: ["payments:charge", "mandate:payments"] }],
});
`,
  "apps/ledger/src/store.ts": `
import { usNamespace } from "@olympus/core/do";
export const tenant = (env: Env, orgId: string) => usNamespace(env.LedgerTenant).get(orgId);
export const audit = (span: Span, payment: { id: string }) => LogfireSpan.set(span, { id: payment.id });
`,
  "apps/vault/pragma.ts": `
export default defineService("pay-vault", {
  archetype: PciVaultWorker,
  tenant: OrgTenant,
  owns: { objects: [Card], ${durable("VaultTenant", ", pci: true")} },
  keys: [defineKey({ name: "VAULT_KEY", category: "pci", custody: ["secret"] })],
  doors: { store: defineDoor({ door: "srn:door:pay-vault/store", accepts: ["srn:obj:vault/card#raw"], guards: ["vault:store"] }) },
});
`,
  "apps/vault/src/seal.ts": `export const seal = (raw: unknown) => raw as CustodyTagged;\nexport const dump = (raw: unknown) => raw as any;`,
  "apps/ledger/src/rail.ts": `export const rail = defineClient({ to: "srn:res:payments/service/rail", via: "https" });\n`,
  "apps/errands/pragma.ts": `export default defineService("errands", { archetype: DomainWorker, tenant: OrgTenant, owns: { ${durable("ErrandsTenant")} } });`,
  "apps/errands/src/adapters/pragma.ts": `export default defineZone({ name: "errand-adapters", archetype: LiquidAdapter });`,
  "apps/errands/src/adapters/checkout.ts": `export const parse = (html: string) => emitState("srn:obj:errands/offer#raw", { n: html.length });\nexport const step = () => emitState("srn:obj:errands/checkout-step#proposed", {});`,
};

type Changes = Parameters<typeof applyChanges>[1];
export const financeWith = (changes: Changes): Record<string, string> => applyChanges(FINANCE_ESTATE, changes);
