---
name: pragma
description: >-
  Use when authoring, modifying, or verifying `@sibylline-labs/pragma` inline
  architecture declarations (`@pragma:calls`, `@pragma:key`, `@pragma:uses`,
  `@pragma:emits`, `@pragma:queue`, `@pragma:consumes`, `@pragma:acts`,
  `@pragma:entry`) or descriptors (`defineEventProducer`,
  `defineEventConsumer`, `defineEntrypoint`), editing `pragma.yaml`
  manifests (`discover.paths`, `reads`, `events`, `objects`, `kinds`) or
  `pragma.boundaries.{yaml,yml,json,ts}` policy files, resolving `pragma lint`
  or `pragma check` findings (including external-door G-Auth and G-Posture
  findings), or exporting architecture graphs and target
  deltas with the standalone `pragma` CLI.
---

# Pragma

`@sibylline-labs/pragma` derives your architecture graph directly from source code and enforces service boundaries locally with zero accounts or network calls.

Inline pragmas live at the code site they describe so architectural facts move, change, and get reviewed in the same diff as the implementation.

## Eight Pragma Families

| Marker | Fact declared | Code site | Reference |
|---|---|---|---|
| `@pragma:calls` | Runtime call to another service or resource (`calls`, `via`, `gated_by`, `contract`, `carries`, `events`) | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:key` | Env var or secret (`type`, `owner`, `required`, `srn`, `category`, `trust_boundary`, `consumed_by`) | TS/TSX `*Env` property JSDoc or Python `#` run above `Field(alias=...)` | [`references/authoring.md`](references/authoring.md) |
| `@pragma:uses` | Consumption of a governed surface (flag, dynamic config, contract, resource) | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:emits` | CDC domain event (`{domain}.{entity}.{action}`) or Cloudflare Queue send (`queue:` + message kinds) | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:consumes` | Typed event consumer from a queue (`queue:`) or a bus/service (`from:`); also `discover.kinds` catalogues and `defineEventProducer`/`defineEventConsumer` descriptors | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:queue` | Queue consumer or producer handler, `messages:` and optional `dead_letter_queue` | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:acts` | Governed-object exception (`fail: open` with `because:`, `implements:`, `form:`) | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |
| `@pragma:entry` | External door (`door`, `exposure`, `auth`, `principals`, `impact_floor`, `calls`) for hosts no `defineEntrypoint` descriptor or wrangler config covers | TS/TSX `/** */` JSDoc or Python function docstring | [`references/authoring.md`](references/authoring.md) |

Descriptors state the same facts with no pragma, read statically by callee name: `defineEventProducer` / `defineEventConsumer` (event flows) and `defineEntrypoint` (external doors). A pragma restating a descriptor is a `*-derived-redundant` error.

Backwards-compatible aliases (`pragma:*`, `@pragma:seam`, `eris:*`) are also recognized. Never put pragmas in `//` line comments or unattached comments — reconciliation fails loudly with `*-line-comment` or `*-marker-unlifted`.

## Confirm `discover.paths` Coverage First

`pragma lint`, `pragma graph`, and `pragma check` only scan files opted in by a `pragma.yaml` (or `eris.yaml`) `discover:` block:

```yaml
service: billing
discover:
  paths: [src]      # repo-root or manifest-relative trees OWNED by this service
  reads: [shared]   # optional shared code this service runs without owning
```

- A pragma outside every manifest's `discover.paths` is **never scanned** (no graph edge, no lint check) or fails with `key-unattributed`.
- Ownership goes to the **most specific** matching `discover.paths` entry (longest path wins; leaf beats root on tie). Overlapping root and leaf paths scan each file once.
- `discover.reads` includes shared directories in scanning for key delivery and `consumed_by` read verification without transferring ownership.
- Keep **one** manifest per directory (`pragma.yaml` or `eris.yaml`, never both -> `manifest-ambiguous`).

## What Your Change Owes

| Change | Pragma & policy obligation |
|---|---|
| New env var / `*Env` scalar / `Field(alias=...)` | Add `@pragma:key` at the declaration site (`type` + `owner` required) or exempt in `ungoverned:` (`key-undeclared`) |
| New `secret` key | Set `consumed_by` only to services that own or `discover.reads` the file (`key-grant-unread`); plain/tf keys derive to readers automatically |
| Shared helper read by another service | Add the shared path to the reader manifest's `discover.reads` and grant needed secrets via `consumed_by` |
| Renamed, retyped, or deleted key/call | Update or delete the inline pragma in the same diff; drop any duplicate manifest `keys:` or `seams:` conflict |
| New outbound call to a service or vendor | Add `@pragma:calls` on the calling function; verify the vendor is listed in `pragma.boundaries.*` `services.<svc>.vendors` |
| Reading an external flag or contract | Add `@pragma:uses` on the reading function |
| CDC event emission | Add `@pragma:emits` on the emitting function; ensure one manifest declares `discover.events` or use full `srn:contract:...` |
| Queue producer / consumer / DLQ in `wrangler` | Pair every wrangler queue producer with `@pragma:emits` (`queue:`) or `@pragma:queue` (`role: producer`), and every consumer + DLQ with `@pragma:queue`. Lint reads `wrangler.{json,jsonc,toml}` only, not `cloudflare.config.ts` |
| Typed event consumed, or a catalogued kind sent | Add `@pragma:consumes` / `@pragma:emits`, or a `defineEventConsumer` / `defineEventProducer` descriptor (never both); list the kind in the `discover.kinds` catalogue and any `events:` allowlist |
| External door or public Worker | Add `@pragma:entry` or a `defineEntrypoint` descriptor (never both; never restate wrangler-derived `exposure`). Absent `auth` is never `none`; G-Auth (`entry-*`) and G-Posture (`auth-weakened`, `principal-widened`, `delegated-dangling`) enforce it |
| Governed-object fail-open or foreign check | Add `@pragma:acts` with `object:` plus `fail: open` + `because:`, `implements:`, or `form:`; never restate `fail: closed` |
| New service or tighter boundaries | Add or prune the service row, `vendors`, `isolatedFrom`, `events`, `edgeKeys`, or `forbiddenImports` in `pragma.boundaries.{yaml,yml,json,ts}` |

## Verify Before Opening a PR

Run both checks locally from the repository root (`ast-grep` must be on `PATH`):

```bash
pragma lint
pragma check --base origin/main
```

Optional visualization, pre-code target delta, and `linear:extension` risk-score checks:

```bash
pragma graph --format mermaid          # or --format json / --format html --out architecture.html / --graph <file>
pragma diff target.delta.json --format mermaid
pragma check --base origin/main --format linear-extension
```

Every `error` in `pragma lint` (all pragma syntax/estate slugs except the `key-consumed-by-on-plain`, `event-unemitted`, and `event-archive-only` warnings) and every blocking finding in `pragma check` (all rules except the `exposure-widened` notice) exits `1`. Ensure `ast-grep` is installed (`scanner-missing` fails closed) and target files fall under `discover.paths`.

## Reference Index

| Need | File |
|---|---|
| Full grammar, SRN formats, TS + Python templates, `pragma.yaml` fields | [`references/authoring.md`](references/authoring.md) |
| Boundary policy schema, static TS policies, rules, graph & delta workflows | [`references/boundaries.md`](references/boundaries.md) |
| Complete error & finding slug catalog, severities, and exact fixes | [`references/findings.md`](references/findings.md) |
