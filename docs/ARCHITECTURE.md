# Architecture & Graph Schema

## Pipeline

```text
pragma.yaml / eris.yaml + cloudflare.config.ts or wrangler.{json,jsonc,toml} + source files
  -> Worker configs, cloudflare.config.ts read statically per mode (src/core/graph/cf-config/)
  -> ast-grep pooled scan, one match per site across overlapping discover.paths (patterns/sgconfig.yml)
  -> pure pragma lifters + non-crossing marker reconciliation (src/core/pragma/)
  -> event catalogues + event/door descriptors, read statically (src/core/events/, src/core/entrypoints/)
  -> estate lint checks (src/core/lint/)
  -> deterministic GraphIngest 0.8.0 assembler (src/core/graph/assemble.ts)
  -> renderers (JSON, Mermaid, interactive HTML) & boundary checker (src/core/policy/)
```

## GraphIngest 0.8.0 Compatibility

`pragma graph --format json` emits a deterministic `GraphIngest` (`schema_version: "0.8.0"`) payload, and every reader accepts `0.7.0` and `0.8.0` documents (`pragma graph --graph <file>` renders an existing one):

- **Nodes**: `service`, `config_key`, `resource`, `contract`, `flag`, `dynamic_config`, `chain_address`, `pint_scope`, `sri_resource`, `event`, `entrypoint`.
- **Edges**: `calls`, `consumes`, `provides`, `inherits`, `shares_resource`, `maps_to`, `emits` (keyed as `<type>:<from>-><to>`). `emits` runs producer → event; a consumer `consumes` the event with an optional `role` (`handle`, `archive`, `relay`).
- **Events and entrypoints**: an event is `srn:event:<owner>/<name>[@<major>]` with a one- to three-segment dotted name (`ask`, `member.left@1`), and may state `actions`, `subjects` and `envelope`. An entrypoint is `srn:entrypoint:<service>/<door>` and may state `exposure`, `auth`, `principals` and `impact_floor`; an `auth` entry of kind `none` needs a non-empty `because`, a `delegated` one needs `verified_by`, and neither `auth` nor `principals` may be empty. These are governance metadata: nothing authorizes a request from them. Doors come from `@pragma:entry` and `defineEntrypoint` descriptors; a door's `exposure` defaults to its host Worker's, derived from its `cloudflare.config.ts` or wrangler config (routes and custom domains, `workers_dev`, `preview_urls`). Each door draws `host -provides-> door` and `door -calls-> target` (including its `delegated` verifier): no new edge types.
- **Documents from other producers**: a node may carry `category`, `trust_boundary` and `derived_from`; an edge may carry `env`; an object act's `from` is one state or a list (`["draft", "pending"]`), and it may carry `admits`, `enforces` and `raises`. A diff reads `from: "a"` and `from: ["a"]` as the same.
- **Open `EnvSlug` & `env_mappings`**: any environment slug matching `/^[a-z0-9][a-z0-9._-]{0,63}$/` (for example `staging`, `production`, `eu-west-1`) is accepted in manifests and projected onto optional `env_mappings[]`.
- **Secret Default-Deny**: `plain` and `tf` keys inherit across leaf services and `discover.reads` scopes; `secret` keys on a root manifest never fan out automatically unless explicitly granted via `consumed_by:`.

## Pre-Code Target Deltas (`target.delta.json`)

Both `kind: "pragma.graph-target"` and backwards-compatible `kind: "eris.graph-target"` (`version: 1`) are supported by `pragma diff` and `pragma check`:

- `baseline.file` resolves relative to the delta file, and `baseline.sha256` fails closed on baseline drift (`graph-target-baseline-drift`).
- Absent fields and explicit empty arrays (`[]`) stay distinct (`gated_by` omitted vs `gated_by: []`).
- `gateDiff` enforces delta-invariance: scope and `measurement.unmeasured` selectors narrow only untouched background edges and never suppress intended additions, edits, removals, or unstated live output.
