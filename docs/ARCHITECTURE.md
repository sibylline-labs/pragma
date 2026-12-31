# Architecture & Graph Schema

## Pipeline

```text
source files (.ts/.tsx/.mts/.py) + services, doors and clients from pragma.ts
  + cloudflare.config.ts or wrangler.{json,jsonc,toml}
  -> workspace walk, file-to-service mapping, infra facts            (src/io/workspace.ts, src/io/infra.ts)
  -> pure TS and Python lexers, type index, primitive extraction     (src/core/parse/)
  -> two-edge graph assembler and trust-anchor propagation           (src/core/graph/)
  -> six gates: Boundary, Mint, Trust, Contract, Posture, Coherence  (src/core/verify/)
  -> renderers: JSON, Mermaid, self-contained HTML, diff md/text/json/mermaid/html (src/core/render/)
```

`pragma.ts` files go through a separate kernel, which reads the same repository as `path -> source`:

```text
pragma.ts files + governed .ts/.js sources + Worker configs          (src/io/v2-workspace.ts, or memory)
  -> strict descriptor reader and directory cascade                  (src/core/v2/)
  -> directory-rule gates and the override engine                    (src/core/v2/verify/)
  -> findings, overrides[], obligations[]
```

`src/core/v2/project.ts` adds the doors and clients of each `defineService` to the parsed sources, so `GraphV1` and the graph gates include them. Every other descriptor stays with this kernel. See [Directory Rules](PRAGMA-TS.md).

Everything from parsing onward is pure: no filesystem, network or subprocess access, and no user code is evaluated. `pragma check` / `pragma diff` assemble the base graph from a git ref in a detached worktree inside `.git/` (`src/io/base-graph.ts`), or read a saved graph file.

## Graph Schema `1.0.0-alpha1`

`pragma graph --format json` emits a deterministic `GraphV1` document (`src/contracts/schema.ts`):

```json
{ "schema_version": "1.0.0-alpha1", "source": "...", "generated_at": "...", "nodes": [], "edges": [], "transitions": [] }
```

- **Nodes**: one kind per SRN scheme — `svc`, `door`, `res`, `obj`, `wire`, `secret`, `flag`, `config` (`srn:<kind>:...`, at most 256 characters). A node carries `id`, `kind`, `name`, `owner`, `declarations[]` (path, line, symbol, primitive) and `provenance` (`authored` by a source primitive, `declared` in a `pragma.ts`, or `derived`), plus kind-specific fields: doors carry `exposure`, `via`, `accepts`, `returns`, `envelope`, `guards`, `open`, `impact_floor`, `mints`; objects carry `states`, `order`, `alias`, `derived_from`, `version`; wire envelopes carry `refusals[]`; external resources carry `probe`, `observed`, `env`.
- **Edges**: exactly two forward types.
  - `calls` (`calls:<from>-><to>`): `via`, `in[]`, `out[]`, `envelope?`, `guards?`, `open?`, `pin?`, `trust_anchors` (a formula or `null`).
  - `reads` (`reads:<from>-><to>`): a place reading a `secret`, `flag` or `config`, with optional `required`.
- **Transitions**: `{ name, owner, from[], to, anchor, env? }`, where `anchor` is a trust-anchor formula or `null`.
- **Trust anchors**: a leaf `{ srn, probe?, observed?, env? }` with an `srn:secret:` or `srn:res:` SRN, or `{ allOf: [...] }` / `{ anyOf: [...] }`. Anchors propagate along `calls` edges from minting transitions, to any depth: an internal hop is anchored once every edge into its service is, and a queue consumer once every producer is. A cycle of hops with no anchor of its own stays unanchored.
- **Environment slugs**: `/^[a-z0-9][a-z0-9._-]{0,63}$/` (`prod`, `staging`, `eu-west-1`).
- **Vias**: `binding`, `https`, `queue:push`, `queue:pull`, `ws`, `cron`. **Exposures**: `public`, `webhook`, `binding`, `queue`, `cron`.

Seven schema edge cases (WebSockets, multi-leg OAuth, SSRF-bounded targets, cron, opaque proxies, refusal unions, FastAPI) are recorded in [v1-torture-tests.md](v1-torture-tests.md).

## Renderers

- `json`: the `GraphV1` document.
- `mermaid`: a flowchart (`--direction LR|TB`; `--include-reads` adds `reads` edges).
- `html`: a self-contained page with no CDN (`--with-findings` overlays gate findings).
- Diff (`pragma diff`): `md` (the PR comment), `text`, `json`, `mermaid`, `html`.
