/** Where a static read of the source ends, and what has to take over. */

export interface CeilingRow {
  readonly disclosure: string;
  readonly catches: string;
  readonly misses: string;
  readonly next: string;
}

export const CEILING: readonly CeilingRow[] = [
  {
    disclosure: "Lightdash: server token sent to a chosen host",
    catches: "A client that takes its host from the user and also carries the service's own credentials.",
    misses: "A client nobody declared, and what the cloud identity behind the token may read.",
    next: "Cloud IAM scoped to one instance, and an egress allowlist.",
  },
  {
    disclosure: "Lightdash: DuckDB checks bypassed, export browser taken over",
    catches: "Nothing. Neither bug is visible in a declaration.",
    misses: "Behaviour inside a query engine or a headless browser.",
    next: "A sandbox around that component, with no internal network and no admin session inside it.",
  },
  {
    disclosure: "PostHog: internal reach, retired endpoint, SQL injection",
    catches: "A caller the service did not list, a deprecated endpoint past its date, and SQL built in a template string.",
    misses: "A request forged at run time.",
    next: "Network rules that deny internal traffic by default, and database logins limited to the tables a service needs.",
  },
  {
    disclosure: "PostHog: API keys inside prompts and traces",
    catches: "Nothing. The keys arrived as ordinary text from users.",
    misses: "The content of any value at run time.",
    next: "Redaction on ingest, tested by planting a fake key and searching every store for it.",
  },
  {
    disclosure: "Yotpo: missing secret, inherited admin permission",
    catches: "Both code patterns.",
    misses: "How the breach happened. Yotpo's notice does not link either bug to it.",
    next: "A test that every admin action refuses a role without its permission, like the one Yotpo added.",
  },
  {
    disclosure: "Drupal: filters and sorting reveal hidden values",
    catches: "A private field offered for filtering or sorting.",
    misses: "Whether the filter and the access check match the same row.",
    next: "Replay testing: the same requests with and without the hidden value must return the same pages.",
  },
  {
    disclosure: "1Password and Redis: risky workflows",
    catches: "Tag deploys with no environment or ancestry check, and secrets readable from any branch.",
    misses: "Whether an environment really requires a reviewer, who may push a tag, and a workflow added on a new branch.",
    next: "The security-surface pack for Gates runs the same workflow checks on pull requests. GitHub rulesets and protected environments enforce the rest.",
  },
  {
    disclosure: "1Password and Redis: stolen GitHub tokens",
    catches: "Nothing. The attacker held a valid credential.",
    misses: "Laptops, OAuth grants and who is really using a token.",
    next: "Short-lived OIDC credentials for CI. Mandate can require a signed, narrow approval before a deploy. Demeter runs coding agents in microVMs that hold no long-lived GitHub token.",
  },
];

export const LIMITS: readonly string[] = [
  "The repositories are small models we wrote from public reports. They are not the teams' code, and the lab contacts nobody's systems.",
  "Nothing here shows that Pragma would have prevented any of these incidents.",
  "The checks read declarations and source text. Code that hides its intent, by accident or on purpose, can pass them.",
];
