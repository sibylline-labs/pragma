# `@sibylline-labs/pragma-lab`

Lightdash, PostHog, Yotpo, Drupal, 1Password and Redis published details of security incidents or fixes in late 2026. This lab turns nine of those bugs into small models and runs [Pragma](https://github.com/sibylline-labs/pragma)'s checks on each one, before and after the fix. Thank you to all six teams for sharing what they found.

```bash
bunx @sibylline-labs/pragma-lab
# or
npx @sibylline-labs/pragma-lab
```

No account, network access or configuration needed.

## Scenarios

| `--scenario` | What happened | Rule that reports it |
|---|---|---|
| `lightdash-connection-test` | A connection test sent the server's own token to a host the user chose ([GHSA-xrw9-27fh-f28w](https://github.com/lightdash/lightdash/security/advisories/GHSA-xrw9-27fh-f28w)) | `sec-dynamic-host-credential` |
| `posthog-internal-reach` | A bug in the MCP server let requests reach internal services ([report](https://posthog.com/blog/posthog-attack-dec-2026)) | `arch-entrypoint-caller-denied` |
| `posthog-retired-endpoint` | A deprecated internal endpoint was still served ([fix](https://github.com/PostHog/posthog/commit/44b60151b095cd20d679dbb2dfa7c055c4519211)) | `sec-deprecated-door-expired` |
| `posthog-query-column` | That endpoint had a SQL injection bug | `sec-raw-sql-interpolation` |
| `yotpo-missing-secret` | A request with no secret matched a store with no key saved ([fix](https://github.com/YotpoLtd/magento2-module-yotpo-loyalty/pull/85)) | `sec-empty-secret-compare` |
| `yotpo-default-admin` | Admin actions inherited the permission every admin has ([fix](https://github.com/YotpoLtd/magento2-module-core/pull/264)) | `sec-default-admin-inherited` |
| `drupal-hidden-field` | Filtering and sorting revealed restricted values ([CVE-2026-154269](https://www.drupal.org/sa-core-2026-020)) | `sec-private-field-queryable` |
| `onepassword-tag-release` | A tag on unreviewed code was deployed to production ([report](https://1password.com/blog/security-incident-root-cause-remediation-nov-2026)) | `ci-unreviewed-tag-deploy` |
| `redis-branch-secrets` | Workflows pushed with stolen tokens exposed credentials ([report](https://redis.io/blog/security-incident-redis-development-systems-122026/)) | `ci-unprotected-secret-workflow` |

Yotpo's incident notice does not link either of its two bugs to its breach, and neither do we.

The lab calls `verifyVirtualRepo` and `verifyVirtualWorkflows` from `@sibylline-labs/pragma/browser`. It has no detectors of its own. A scenario passes only when the vulnerable model produces the expected finding and no other, and the hardened model produces none.

## The Honest Ceiling

The lab ends with a table of what static checks cannot see in each disclosure, and what has to take over: network rules, sandboxes, replay tests, repository settings or short-lived credentials. Some rows say Pragma catches nothing.

Also keep in mind:

- The models are ours, written from the public reports. They are not the teams' code.
- Nothing here shows that Pragma would have prevented any of these incidents.

## Options

| Option | Effect |
|---|---|
| `--scenario <id>` | Run one scenario |
| `--json` | Print the report as JSON. It holds no timings, so one version always prints the same bytes |

Exit codes: `0` every scenario went from red to green, `1` one did not, `2` bad usage.

## License

MIT. The bundle includes other open source packages; their licences are in `dist/THIRD-PARTY-LICENSES.txt`.
