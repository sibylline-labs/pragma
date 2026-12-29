/** Reads the files the `pragma.ts` kernel looks at from disk or from a git ref. */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { GraphV1, V1Observations } from "../contracts/index";
import { assembleV1Graph } from "../core/graph/assemble";
import type { V2Workspace } from "../core/v2/ir";
import { classifyRepoFile, SKIP_DIRS } from "../core/v2/paths";
import { parseV2Workspace, type ParseV2Options } from "../core/v2/workspace";
import { withBaseCheckout } from "./base-graph";
import { listDir, loadV1Workspace, type LoadV1WorkspaceOptions } from "./workspace";

export type LoadV2Options = Omit<ParseV2Options, "parseToml">;

export function loadV2Workspace(rootDir: string, opts: LoadV2Options = {}): V2Workspace {
  const root = resolve(rootDir);
  const paths: { rel: string; kind: string }[] = [];
  const walk = (dirRel: string): void => {
    for (const e of listDir(join(root, dirRel), dirRel === "") ?? []) {
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(rel);
        continue;
      }
      const kind = e.isFile() ? classifyRepoFile(rel, opts.includeTests) : null;
      if (kind) paths.push({ rel, kind });
    }
  };
  walk("");
  // Without a pragma.ts only leftover YAML matters, so other files stay unread.
  const governed = paths.some((p) => p.kind === "pragma");
  const files = paths
    .filter((p) => governed || p.kind === "yaml-manifest")
    .map((p) => [p.rel, p.kind === "yaml-manifest" ? "" : readFileSync(join(root, p.rel), "utf8")]);
  return parseV2Workspace(Object.fromEntries(files), { ...opts, parseToml: Bun.TOML.parse });
}

export interface BaseRevision {
  readonly graph: GraphV1;
  readonly workspace: V2Workspace;
}

/** Graph and `pragma.ts` workspace at a git ref, or null when it cannot be checked out and read. */
export function loadBaseRevision(
  cwd: string,
  baseRef: string,
  opts: LoadV1WorkspaceOptions & { readonly observations?: V1Observations } = {},
): BaseRevision | null {
  return withBaseCheckout(cwd, baseRef, (dir) => ({
    graph: assembleV1Graph(loadV1Workspace(dir, opts), { observations: opts.observations }).graph,
    workspace: loadV2Workspace(dir, { includeTests: opts.includeTests }),
  }));
}
