/**
 * One model per checkable bug in the disclosures. Each holds the same small repository twice, before
 * and after the fix. The code is ours, written to have the shape the team described; none of it is
 * copied from their products.
 */

import type { V2FindingSlug, VirtualRepo, WorkflowFindingSlug } from "../../../src/core/browser";

export type RuleId = V2FindingSlug | WorkflowFindingSlug | "sec-empty-secret-compare" | "sec-raw-sql-interpolation";

export interface Source {
  readonly label: string;
  readonly url: string;
}

export interface Scenario {
  readonly id: string;
  readonly team: string;
  readonly title: string;
  /** What the team, or its public fix, says happened. */
  readonly reported: string;
  /** How the model differs from the real thing. */
  readonly model: string;
  readonly sources: readonly [Source, ...Source[]];
  /** The only rule that may report the vulnerable repository. */
  readonly expect: RuleId;
  readonly vulnerable: VirtualRepo;
  readonly hardened: VirtualRepo;
  readonly ends: string;
}

/** The one file that differs between the two states. */
type Change = readonly [path: string, vulnerable: string, hardened: string];

const states = ([path, vulnerable, hardened]: Change, shared: VirtualRepo = {}): Pick<Scenario, "vulnerable" | "hardened"> => ({
  vulnerable: { ...shared, [path]: vulnerable },
  hardened: { ...shared, [path]: hardened },
});

const ESTATE = 'export default defineEstate({ name: "lab", packs: [ArchPropertyPack] });\n';

const service = (name: string, body: string): string => `export default defineService("${name}", {
  archetype: DomainWorker,
  tenant: OrgTenant,
${body}
});
`;

const POSTHOG: Source = { label: "PostHog incident report", url: "https://posthog.com/blog/posthog-attack-dec-2026" };
const POSTHOG_FIX: Source = {
  label: "PostHog fix 44b60151",
  url: "https://github.com/PostHog/posthog/commit/44b60151b095cd20d679dbb2dfa7c055c4519211",
};

const connectionTest = (identity: boolean): string => service("connections", `  clients: {
    connectionTest: defineClient({
      to: "srn:res:bigquery/service/bigquery",
      via: "https",
      dynamicHost: true,
      serviceIdentity: ${identity},
    }),
  },`);

const RETIRED_DOOR = `    legacyQuery: defineDoor({
      door: "srn:door:propdefs/legacy-query",
      accepts: ["srn:obj:lab/org#ctx"],
      deprecated: { sunsetBefore: "2026-06-01" },
    }),
`;

const propdefs = (extraDoor = ""): string => service("propdefs", `  doors: {
${extraDoor}    lookup: defineDoor({
      door: "srn:door:propdefs/lookup",
      entrypoint: "LookupEntrypoint",
      accepts: ["srn:obj:lab/org#ctx"],
      allowedCallers: ["web"],
    }),
  },`);

const WEB_API = service("web", `  doors: {
    api: defineDoor({
      door: "srn:door:web/api",
      entrypoint: "ApiEntrypoint",
      accepts: ["srn:obj:lab/org#ctx"],
      allowedCallers: ["mcp"],
    }),
  },`);

const mcp = (door: string, entrypoint: string): string => service("mcp", `  clients: {
    data: defineClient({ to: "srn:door:${door}", via: "binding", entrypoint: "${entrypoint}" }),
  },`);

/** PostHog-shaped base: the MCP server calls the web API, and only the web API calls the lookup service. */
const PROPDEFS_ESTATE: VirtualRepo = {
  "pragma.ts": ESTATE,
  "apps/mcp/pragma.ts": mcp("web/api", "ApiEntrypoint"),
  "apps/propdefs/pragma.ts": propdefs(),
  "apps/web/pragma.ts": WEB_API,
};

const adminDoor = (guards: string): string => service("store-admin", `  doors: {
    downloadLogs: defineDoor({
      door: "srn:door:store-admin/download-logs",
      accepts: ["srn:obj:lab/admin#session"],
      admin: true,
${guards}    }),
  },`);

const articleList = (sortable: string): string => service("content", `  owns: { objects: [Article] },
  doors: {
    list: defineDoor({
      door: "srn:door:content/list",
      accepts: ["srn:obj:lab/visitor#anonymous"],
      queryObject: Article,
      filterableFields: ["title"],
      sortableFields: [${sortable}],
    }),
  },`);

const releaseWorkflow = (environment: string, ancestry: string): string => `name: release
on:
  push:
    tags: ["release/*"]
jobs:
  deploy:
    runs-on: ubuntu-latest
${environment}    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
${ancestry}      - run: ./scripts/deploy.sh
`;

const buildWorkflow = (environment: string): string => `name: build
on: push
jobs:
  build:
    runs-on: ubuntu-latest
${environment}    steps:
      - uses: actions/checkout@v4
      - run: ./build.sh
        env:
          SIGNING_KEY: \${{ secrets.SIGNING_KEY }}
`;

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "lightdash-connection-test",
    team: "Lightdash",
    title: "A connection test sends the server's own token to a host the user chose",
    reported:
      "BigQuery settings accepted a custom API endpoint. When the server tested the connection it signed in with its own Google identity and sent that identity's token to the endpoint.",
    model: "The connection test is declared as a client whose host comes from user input.",
    sources: [
      { label: "GHSA-xrw9-27fh-f28w", url: "https://github.com/lightdash/lightdash/security/advisories/GHSA-xrw9-27fh-f28w" },
      { label: "Lightdash incident report", url: "https://www.lightdash.com/blog/incident-report-december-6" },
    ],
    expect: "sec-dynamic-host-credential",
    ...states(["apps/connections/pragma.ts", connectionTest(true), connectionTest(false)], { "pragma.ts": ESTATE }),
    ends: "The rule reads the declaration. It cannot see what a cloud identity may read, which decided how far the stolen token reached.",
  },
  {
    id: "posthog-internal-reach",
    team: "PostHog",
    title: "The MCP server reaches an internal service that never expected it",
    reported: "A bug in the MCP server let the attacker send requests to internal services.",
    model: "PostHog has not described the bug itself. We model the reach as a service binding, and the internal service lists who may call it.",
    sources: [POSTHOG],
    expect: "arch-entrypoint-caller-denied",
    ...states(["apps/mcp/pragma.ts", mcp("propdefs/lookup", "LookupEntrypoint"), mcp("web/api", "ApiEntrypoint")], PROPDEFS_ESTATE),
    ends: "This refuses a declared route. A request forged at run time needs network rules that deny internal traffic by default, which PostHog has extended to its MCP server.",
  },
  {
    id: "posthog-retired-endpoint",
    team: "PostHog",
    title: "A deprecated endpoint is still being served",
    reported: "Through the MCP server, the attacker reached a deprecated internal endpoint. PostHog's fix deleted the unused API.",
    model: "The sunset date is ours. A real one would be set when the endpoint was deprecated.",
    sources: [POSTHOG_FIX, POSTHOG],
    expect: "sec-deprecated-door-expired",
    ...states(["apps/propdefs/pragma.ts", propdefs(RETIRED_DOOR), propdefs()], PROPDEFS_ESTATE),
    ends: "Someone has to mark the endpoint as deprecated first. The rule turns that note into a deadline; it does not discover unused endpoints.",
  },
  {
    id: "posthog-query-column",
    team: "PostHog",
    title: "Request text becomes part of a SQL statement",
    reported: "The deprecated endpoint had a SQL injection bug.",
    model: "The real endpoint was written in Rust. This is the same kind of mistake in TypeScript, on a column name.",
    sources: [POSTHOG_FIX, POSTHOG],
    expect: "sec-raw-sql-interpolation",
    ...states([
      "apps/propdefs/src/query.ts",
      `export const listDefinitions = (db: Db, teamId: number, orderBy: string) =>
  db.query(\`SELECT name FROM property_definitions WHERE team_id = $1 ORDER BY \${orderBy}\`, [teamId]);
`,
      `const QUERIES = {
  name: "SELECT name FROM property_definitions WHERE team_id = $1 ORDER BY name",
  created: "SELECT name FROM property_definitions WHERE team_id = $1 ORDER BY created_at",
} as const;

export const listDefinitions = (db: Db, teamId: number, orderBy: keyof typeof QUERIES) =>
  db.query(QUERIES[orderBy], [teamId]);
`,
    ], PROPDEFS_ESTATE),
    ends: "The rule sees SQL written as a template string. SQL assembled another way, such as by joining an array, gets past it.",
  },
  {
    id: "yotpo-missing-secret",
    team: "Yotpo",
    title: "A request with no secret matches a store with no key saved",
    reported:
      "In the Magento loyalty extension, a request without a shared secret matched store views that had the module enabled but no key saved. The fix rejects empty secrets and compares with hash_equals.",
    model: "The extension is written in PHP; this is the same comparison in TypeScript. Yotpo's incident notice does not link this bug to its breach, and neither do we.",
    sources: [{ label: "Yotpo loyalty extension, pull request 85", url: "https://github.com/YotpoLtd/magento2-module-yotpo-loyalty/pull/85" }],
    expect: "sec-empty-secret-compare",
    ...states([
      "apps/loyalty/src/auth.ts",
      `export const findStore = (stores: readonly Store[], presented: string) =>
  stores.find((store) => presented === store.sharedSecret);
`,
      `import { verifySharedSecret } from "./verify-shared-secret";

export const findStore = (stores: readonly Store[], presented: string) =>
  stores.find((store) => verifySharedSecret(presented, store.sharedSecret));
`,
    ], {
      "pragma.ts": ESTATE,
      "apps/loyalty/pragma.ts": service("loyalty", `  doors: {
    webhook: defineDoor({ door: "srn:door:loyalty/webhook", accepts: ["srn:obj:lab/request#raw"] }),
  },`),
      "apps/loyalty/src/verify-shared-secret.ts": `import { timingSafeEqual } from "node:crypto";

/** Refuses an empty value, then compares in constant time. */
export function verifySharedSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}
`,
    }),
    ends: "The rule goes by names such as sharedSecret or apiKey. A secret held in a variable called value is not recognised.",
  },
  {
    id: "yotpo-default-admin",
    team: "Yotpo",
    title: "An admin action inherits the permission every admin has",
    reported:
      "In the Magento core extension, the log download and order sync reset actions named no permission of their own, so they fell back to the one every admin role has. The fix names one.",
    model: "A Magento controller is modelled as an admin door. Yotpo's incident notice does not link this bug to its breach, and neither do we.",
    sources: [{ label: "Yotpo core extension, pull request 264", url: "https://github.com/YotpoLtd/magento2-module-core/pull/264" }],
    expect: "sec-default-admin-inherited",
    ...states(["apps/store-admin/pragma.ts", adminDoor(""), adminDoor('      guards: ["reviews:settings"],\n')], { "pragma.ts": ESTATE }),
    ends: "The rule proves a specific permission is declared. A test has to prove the handler enforces it; Yotpo added one that covers every admin controller in the module.",
  },
  {
    id: "drupal-hidden-field",
    team: "Drupal",
    title: "Sorting by a hidden field reveals something about its value",
    reported:
      "The JSON:API module did not sufficiently check access to restricted data. In the code before the fix, a filter and its access check could match different rows, and hidden items kept their place in sorted pages.",
    model: "We model only the part visible in a declaration: a private field offered for sorting.",
    sources: [{ label: "Drupal advisory for CVE-2026-154269", url: "https://www.drupal.org/sa-core-2026-020" }],
    expect: "sec-private-field-queryable",
    ...states(["apps/content/pragma.ts", articleList('"created", "reviewer"'), articleList('"created"')], {
      "pragma.ts": `export const Article = defineObject({
  id: "srn:obj:content/article",
  domain: "content",
  states: { draft: "entry", published: "minted" },
  privateFields: ["reviewer"],
});
${ESTATE}`,
    }),
    ends: "Whether a filter and its access check match the same row cannot be read from a declaration. Pragma asks for a replay test instead, listed above as still owed.",
  },
  {
    id: "onepassword-tag-release",
    team: "1Password",
    title: "A tag on unreviewed code goes straight to production",
    reported: "With a stolen GitHub token, the attacker tagged unreviewed code as a release, and the release automation deployed it.",
    model: "The workflow is ours. 1Password now lets only approved release automation create release tags.",
    sources: [{ label: "1Password root cause report", url: "https://1password.com/blog/security-incident-root-cause-remediation-nov-2026" }],
    expect: "ci-unreviewed-tag-deploy",
    ...states([
      ".github/workflows/release.yml",
      releaseWorkflow("", ""),
      releaseWorkflow("    environment: production\n", "      - run: git merge-base --is-ancestor HEAD origin/main\n"),
    ]),
    ends: "A tagged commit carries its own copy of the workflow, which an attacker can edit. Repository settings have to stop that: rules on who may create tags, and required reviewers on the environment.",
  },
  {
    id: "redis-branch-secrets",
    team: "Redis",
    title: "Any branch can run a job that reads repository secrets",
    reported:
      "With compromised GitHub tokens, the attacker added workflows to public and internal repositories. The ones that ran, in internal repositories, exposed a limited number of credentials.",
    model: "The attacker brought their own workflow. We model the condition it relies on: secrets that a job on any branch can read.",
    sources: [{ label: "Redis incident report", url: "https://redis.io/blog/security-incident-redis-development-systems-122026/" }],
    expect: "ci-unprotected-secret-workflow",
    ...states([".github/workflows/build.yml", buildWorkflow(""), buildWorkflow("    environment: signing\n")]),
    ends: "The check reads the workflows you have. It cannot stop a stolen token from adding another, so the secret itself has to live in a protected environment. It also does not recognise toJSON(secrets) as reading a secret.",
  },
];
