/**
 * Finance property pack (`@sibylline-labs/pragma/finance`): the perimeter for services that
 * move money or hold card data. `FinancialWorker` and `PciVaultWorker` require a verified
 * mandate on every money door, a door for every public method, and keep custody-tagged fields out of logs, prompts and
 * buses; `LiquidAdapter` contains agent-written merchant scripts. Plain data: the kernel
 * enforces every predicate, and every archetype here refuses `// @pragma-allow`.
 */

import { defineArchetype, definePropertyPack, defineZoneArchetype } from "../../contracts/v2/define";

const DO_LOOKUP = {
  memberCall: "get",
  via: "usNamespace",
  message: "Durable Object lookups must go through usNamespace(...) to pin US jurisdiction",
} as const;

/** Field names that carry card, secret or cookie data. A call on a sink may not mention one. */
export const CUSTODY_FIELDS = [
  "pan", "cardNumber", "cvv", "cvc", "expiry", "secret", "clientSecret", "cookie", "setCookie",
] as const;

const CUSTODY_SINKS = {
  fields: CUSTODY_FIELDS,
  sinks: ["Demeter", "LlmPrompt", "BusEnvelope", "LogfireSpan"],
  message: "pci, secret and cookie fields must never reach Demeter, an LLM prompt, a bus envelope or a Logfire span",
} as const;

const MONEY_DOOR = { requireMandate: true, forbidOpen: true, closedInput: true } as const;

export const FinancialWorker = defineArchetype("FinancialWorker", {
  summary: "Money-moving Worker: every money door needs a verified mandate, and it holds no pci, secret or cookie data.",
  graph: {
    ingress: "binding-only",
    owns: { maxDomains: 1, tenant: "required", durableObjects: "owned-only" },
    custody: { forbidTags: ["pci", "secret", "cookie"] },
    moneyDoor: MONEY_DOOR,
    handlerMethods: "declared",
  },
  ast: {
    requireWrapper: [DO_LOOKUP],
    mustPrecede: [{ before: "writeReconcileKey", target: "executePaymentRail", message: "Persist a reconcile key before moving money" }],
    mintedArgs: [{ call: "executePaymentRail", brand: "Minted", message: "The payment amount must be a minted, reserved value" }],
    forbidSinkTags: [CUSTODY_SINKS],
    astGrepRules: ["@sibylline-labs/pragma/rules/finance-no-custody-cast.yml"],
  },
  dst: ["value-conservation"],
  overrides: { mode: "deny" },
});

export const PciVaultWorker = defineArchetype("PciVaultWorker", {
  summary: "Card vault Worker: the only archetype that may hold pci and secret data, and the only one that may cast it.",
  graph: {
    ingress: "binding-only",
    owns: { maxDomains: 1, tenant: "required", durableObjects: "owned-only" },
    custody: { allowTags: ["pci", "secret"] },
    moneyDoor: MONEY_DOOR,
    handlerMethods: "declared",
  },
  ast: { requireWrapper: [DO_LOOKUP], forbidSinkTags: [CUSTODY_SINKS] },
  dst: ["value-conservation"],
  overrides: { mode: "deny" },
});

export const LiquidAdapter = defineZoneArchetype("LiquidAdapter", {
  summary: "Containment for agent-written merchant checkout scripts: emits raw entry states only, mints nothing, calls nothing out.",
  kind: "liquid",
  mayEmit: ["srn:obj:errands/offer#raw", "srn:obj:errands/checkout-step#proposed"],
  forbidMinting: true,
  forbidClients: true,
  forbidImports: [
    "verifier", "defineTransition", "defineClient", "bffClient", "rpcBoundary", "queueClient", "rpcClient", "httpRpcClient", "HeraV1",
    "@sibylline-labs/hera/v1", "@olympus/core/do",
  ],
  overrides: { mode: "deny" },
});

export const FinancePropertyPack = definePropertyPack({
  name: "@sibylline-labs/pragma/finance",
  archetypes: [FinancialWorker, PciVaultWorker],
  zoneArchetypes: [LiquidAdapter],
});
