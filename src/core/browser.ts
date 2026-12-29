/**
 * Browser entry (`@sibylline-labs/pragma/browser`): checks a repository held in memory
 * as `path -> source`. No Node, Bun or network API is reached from here.
 */

import { matchShippedRules } from "./v2/verify/shipped-rules";
import { parseV2Workspace, type ParseV2Options } from "./v2/workspace";
import { verifyV2, type VerifyV2Options, type VerifyV2Result } from "./v2/verify/index";

export * from "../contracts/v2/index";
export * from "./v2/index";
export * from "./packs/index";
export { IN_MEMORY_AST_GREP_RULES } from "./v2/verify/shipped-rules";
export { verifyVirtualWorkflows } from "./workflows";
export type { WorkflowFinding, WorkflowFindingSlug } from "../contracts/workflows";

export type VirtualRepo = Readonly<Record<string, string>>;

export interface VerifyRepoOptions extends ParseV2Options, Omit<VerifyV2Options, "base"> {
  /** The repository before a change. */
  readonly base?: VirtualRepo;
}

/**
 * Parse and verify an in-memory repository in one call. The archetypes' security rules run too,
 * unless `astGrepHits` supplies what ast-grep itself found.
 */
export function verifyVirtualRepo(files: VirtualRepo, opts: VerifyRepoOptions = {}): VerifyV2Result {
  const { base, ...rest } = opts;
  const ws = parseV2Workspace(files, rest);
  return verifyV2(ws, {
    ...rest,
    astGrepHits: rest.astGrepHits ?? matchShippedRules(ws),
    ...(base ? { base: parseV2Workspace(base, rest) } : {}),
  });
}
