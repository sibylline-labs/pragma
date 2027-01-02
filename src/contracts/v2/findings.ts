/** Finding and override records of the `pragma.ts` kernel, with one fix line per slug. */

export const V2_GATE_NAMES = [
  "G-Manifest", "G-Archetype", "G-Ownership", "G-Entrypoint", "G-Authority",
  "G-Value", "G-Custody", "G-Hal", "G-Freshness", "G-Zone",
] as const;
export type V2GateName = (typeof V2_GATE_NAMES)[number];

/** Every slug the kernel adds, with its fix. Keys map 1:1 to `docs/ERRORS.md` headings. */
export const V2_FIXES = {
  "yaml-manifest-deprecated": "delete the YAML manifest and declare the service with defineService in a pragma.ts beside it",
  "pragma-ts-unreadable": "write the descriptor as a static literal using only documented fields",
  "pragma-ts-unresolved": "declare the symbol in this pragma.ts or an ancestor directory's, or pass its property pack to the linter",
  "pragma-ts-duplicate": "keep one declaration and delete or rename the other",
  "pragma-allow-unused": "delete the comment, or correct its slug or line",
  "source-unreadable": "fix the unbalanced string, comment or bracket so the file can be read statically",
  "arch-vendor-forbidden": "move the integration into a service whose archetype allows that vendor",
  "arch-vendor-limit-exceeded": "split the service so each one reaches at most the allowed number of vendors",
  "arch-ownership-conflict": "leave the object in one service's `owns.objects`",
  "arch-ownership-violation": "move the object into the service that owns its domain",
  "arch-tenant-required": "declare `tenant` on the service",
  "arch-key-forbidden": "move the key to a service whose archetype allows it",
  "arch-ingest-must-queue": "publish to a queue client (`via: \"queue:push\"`) in place of a synchronous call, or make the call from a queue door and declare it with `from`",
  "arch-declaration-missing": "declare the vendor, client, key or Durable Object in the service's defineService, or remove it from the source or Worker config",
  "arch-declaration-stale": "delete the declaration, or restore the source or Worker config that uses it",
  "arch-client-binding-mismatch": "wire the client factory to the binding that targets the declared client, or update defineService",
  "arch-ingress-forbidden": "remove routes under `binding-only`, or add at least one route or custom domain under `custom-domain-only` (under `custom-domain-if-public`, `public`/`webhook` doors require a route or domain and other services forbid routes)",
  "arch-ingress-backdoor-open": "state `workers_dev: false` and `preview_urls: false` in every scope (`workersDev` and `previewUrls` in `cloudflare.config.ts`)",
  "arch-isolated-call": "remove the client or the `isolatedFrom` entry",
  "arch-call-denied": "route the call through a service this archetype may call",
  "arch-ast-rule-violation": "rewrite the flagged code the way the rule's message says",
  "arch-import-forbidden": "remove the import",
  "arch-wrapper-required": "wrap the binding with the helper the archetype names",
  "arch-impure-call": "move the impure call out of the pure module, or pass its result in as an argument",
  "dst-negative-mutants-missing": "list at least one negative mutant for the obligation kind in `dstEvidence`",
  "dst-projection-missing": "point `projectionModule` at a source file under the service directory",
  "arch-order-violated": "make the required call in its own awaited statement, earlier in the same or an enclosing block",
  "arch-do-ownership-violation": "call a door of the service that owns the Durable Object",
  "arch-entrypoint-caller-denied": "remove the binding, or add the caller to the door's `allowedCallers`",
  "arch-entrypoint-undeclared": "declare a door for the bound entrypoint, or bind a declared one",
  "arch-method-undeclared": "declare a door for the method or list it in a door's `methods`, or make it `#private`",
  "arch-entrypoint-stale-caller": "remove the caller from `allowedCallers`",
  "custody-scope-violation": "move the tagged data into a service whose archetype may hold it",
  "custody-sink-violation": "drop or redact the field before the call",
  "finance-money-door-open": "remove `open` from the money door",
  "finance-mandate-required": "accept a verified mandate state and declare `mandateScope`",
  "finance-money-input-open": "decode the input with `HeraSchema.closedStruct`, which refuses an undeclared key",
  "finance-retry-forbidden": "set `maxRetries: 0`",
  "finance-amount-contract-missing": "set `amountFrom` to a `#reserved` object state",
  "finance-amount-unminted": "pass the payment call a `Minted<...>` value from the mint, with no cast",
  "finance-anchor-frozen": "refresh the anchor observation before relying on it",
  "finance-authority-widened": "restore the scope the base declares",
  "finance-hal-door-missing": "point the link at a declared door",
  "finance-hal-guard-missing": "add the door's guards to the link's `requiredGuards`",
  "zone-import-forbidden": "remove the import, or move the code out of the zone",
  "zone-mint-forbidden": "mint the state outside the zone",
  "zone-client-forbidden": "call out from code outside the zone",
  "zone-emit-disallowed": "emit only the literal states the zone allows",
  "zone-declaration-forbidden": "move the declaration to a pragma.ts outside the zone",
  "sec-dynamic-host-credential": "drop `serviceIdentity`, or pin the client to a configured host",
  "sec-default-admin-inherited": "add a guard of the form `<domain>:<permission>`",
  "sec-deprecated-door-expired": "delete the door",
  "sec-private-field-queryable": "remove the private field from the door's filterable and sortable fields",
} as const satisfies Record<string, string>;

export type V2NewSlug = keyof typeof V2_FIXES;
export const V2_FINDING_SLUGS = Object.keys(V2_FIXES) as readonly V2NewSlug[];

/** Slugs the kernel shares with the graph gates and config readers. */
export type V2FindingSlug = V2NewSlug | "anchor-probe-invalid" | "wrangler-invalid";

export interface V2Finding {
  readonly gate: V2GateName;
  readonly slug: V2FindingSlug;
  readonly tier: "error" | "warn";
  readonly service: string;
  readonly symbol: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fix: string;
}

/** One `// @pragma-allow` that matched a finding, whether or not it was honoured. */
export interface V2OverrideRecord {
  readonly slug: V2FindingSlug | "boundary-raw-transport";
  readonly service: string;
  readonly file: string;
  /** Line of the comment. */
  readonly line: number;
  readonly reason: string;
  readonly honoured: boolean;
}
