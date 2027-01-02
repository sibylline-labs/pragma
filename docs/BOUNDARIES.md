# Gates, Posture & Pins

Pragma enforces six static gates over the graph it derives from code. Five run on a single snapshot (`pragma lint`); `G-Posture` compares a base graph with head (`pragma check`, `pragma diff`). The declarations in code are the policy. Rules about whole services and directories live in [`pragma.ts`](PRAGMA-TS.md) files.

## The Six Gates

| Gate | Enforces | Blocking slugs |
|---|---|---|
| `G-Boundary` | No raw `.fetch` / `.send` bypasses; boundary types resolve to `@pragma:obj` / `@pragma:wire`; authored `via` / `exposure` agree with infra config; no account-subdomain or Version URL backdoor | `boundary-raw-transport`, `boundary-type-missing`, `obj-type-unresolvable`, `via-config-mismatch`, `ingress-backdoor-url` |
| `G-Mint` | Only the owning service mints a `minted` state; every transition has an anchor; external `srn:res:` anchors declare a `probe` | `mint-owner-violation`, `obj-state-owner-conflict`, `mint-unanchored`, `anchor-unprobed`, `anchor-probe-invalid` |
| `G-Trust` | No unanchored path from an external door to a non-open internal target or `srn:res:public-web/...`; no `observed: false` anchor on a transition (a warning on a declared client or door anchor, and on a stale one); no self-forgeable formula on an `independent` state | `trust-unanchored-path`, `trust-anchor-unobserved`, `trust-anchor-stale`, `trust-self-forgeable` |
| `G-Contract` | Caller `in` / `out` / `@ver` / `envelope` match the target door (sync and queue); cross-repo pins verified | `contract-target-missing`, `contract-in-mismatch`, `contract-out-mismatch`, `contract-version-mismatch`, `contract-envelope-mismatch`, `contract-pin-unmeasured` (`--strict`) |
| `G-Posture` | Base to head: no lost anchors, no `minted` to `entry` or partial-order widening (same or cross object), no removed guards, no new unanchored paths, no unjustified `open` | `posture-trust-lost`, `posture-state-widened`, `posture-guard-removed`, `posture-new-unanchored-path`, `posture-open-unjustified` (`posture-exposure-widened` is an advisory warning) |
| `G-Coherence` | No orphaned non-terminal minted states; every `derived_from` parameter is read via `@pragma:key`; anchor environments match | `obj-state-orphaned`, `derived-param-missing`, `env-anchor-mismatch` |

Every slug and its fix is in [ERRORS.md](ERRORS.md).

## CLI

```bash
pragma lint .                                  # text findings; exit 1 on any error-tier finding
pragma lint . --json                           # { ok, errors, warnings, findings, overrides?, obligations?, pin_statuses? }
pragma lint . --pin-cache pragma.pins.json --strict
pragma lint . --observations pragma.observations.json

pragma graph . --format json --out graph.json
pragma graph . --format mermaid --direction LR --include-reads
pragma graph . --format html --out architecture.html --with-findings
pragma graph --graph graph.json --format mermaid

pragma check --base origin/main                # base ref (or saved graph JSON) vs the current directory
pragma check base.json .                       # positional form: <base-graph.json> <head-dir>
pragma check --base origin/main --json         # { status, ok, findings, blocking, obligations? }
pragma diff --base origin/main --format md     # md | text | json | mermaid | html; --out <file>
```

Shared options: `--cwd <dir>` (or a positional directory), `--only <dir,dir>` to limit the scan, `--include-tests` to scan test files. `lint` also takes `--github-annotations` (on by default when `GITHUB_ACTIONS=true`). `pragma-v1` is an alias for `pragma`.

Exit codes: `0` pass, `1` blocking findings (`lint`: any error-tier finding; `check`: any error-tier posture finding, an unreadable `pragma.ts`, a YAML manifest or a widened mandate scope), `2` usage or runtime error. `pragma diff` and `pragma graph` exit `0` once they render, and `2` while a YAML manifest is present.

`lint` also runs the directory rules in `pragma.ts` files. `--only` limits which of their findings are reported; the whole repository is still read, since rules cascade.

## G-Posture Against a Base

`--base` accepts a git ref or a saved `GraphV1` JSON file. A git ref resolves via `git merge-base <ref> HEAD` (falling back to the ref's commit when no common ancestor exists, such as a shallow clone), is checked out as a detached worktree inside `.git/`, assembled with the same options as head, and removed afterwards; in CI fetch full history (`fetch-depth: 0`). The verdicts are monotonic: any weakening of anchors, states, guards or `open` justification between base and head blocks. A newly reachable or widened door is `posture-exposure-widened`, reported for review and never blocking.

Trust anchors are compared by meaning: head passes when every set of proofs that satisfies it also satisfied base. Reordering or tightening a formula passes. Going from `anyOf(allOf(A, B), allOf(C, D))` to `anyOf(A, B, C, D)`, or adding an `anyOf` alternative, is `posture-trust-lost`. A derived anchor counts as well: a new queue producer or a new transition into a state adds an alternative when its anchor differs.

## Observations

External anchors (`srn:res:...`) can carry observation results. `pragma lint`, `graph`, `check` and `diff` read `--observations <file>`, or `pragma.observations.json` in the scanned directory when present:

```json
{
  "anchors": [{ "srn": "srn:res:idp/jwks", "observed": true, "env": "prod", "probe": "https://idp.example.com/.well-known/jwks.json" }],
  "service_envs": { "acme-accounts": "prod" }
}
```

An anchor observed `false` is `trust-anchor-unobserved` (an error on a transition, a warning on an anchor a client or door declares); a stale or expired one on a call warns with `trust-anchor-stale`; anchors from an environment other than their service's are `env-anchor-mismatch`.

## Cross-Repo Pins (`--strict`)

A client with `pin: "<ref-or-sha>"` targeting a door outside the workspace is verified against an object-scoped pin cache: `--pin-cache <file>`, or `pragma.pins.json` in the scanned directory.

- **Reachable cached contract (`reachable: true`):** verified against the pinned door contract (`status: "pinned"`).
- **Degraded remote, cached object digests match:** `unchanged-at-pin`; passes locally, fails closed with `contract-pin-unmeasured` under `--strict`.
- **Degraded remote, no matching cache:** `contract-pin-unmeasured` as a warning locally (`status: "unmeasured"`), an error under `--strict`.

## GitHub Action

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: oven-sh/setup-bun@v2
- uses: sibylline-labs/pragma@v2.0.0-alpha12
  with:
    base-ref: ${{ github.event.pull_request.base.sha }}
    strict: "true"
```

Pin an explicit `v2.0.0-alpha*` tag while Pragma 2.0 is in prerelease. The Action runs the single-snapshot gates on HEAD (`run-lint`), the base-to-head `G-Posture` check (`run-check`), and posts or updates a sticky Markdown and Mermaid diff comment (`comment`). Other inputs: `working-directory`, `observations`, `pin-cache`, `dry-run` (render the comment to disk only), `token`. Outputs: `lint-errors`, `boundary-findings`, `comment-body-file`.
