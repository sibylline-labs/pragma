/**
 * Browser entry (`@sibylline-labs/pragma/browser`): checks a repository held in memory
 * as `path -> source`. No Node, Bun or network API is reached from here.
 */

import { parseV2Workspace, type ParseV2Options } from "./v2/workspace";
import { verifyV2, type VerifyV2Options, type VerifyV2Result } from "./v2/verify/index";

export * from "../contracts/v2/index";
export * from "./v2/index";
export * from "./packs/index";

export type VirtualRepo = Readonly<Record<string, string>>;

export interface VerifyRepoOptions extends ParseV2Options, Omit<VerifyV2Options, "base"> {
  /** The repository before a change. */
  readonly base?: VirtualRepo;
}

/** Parse and verify an in-memory repository in one call. */
export function verifyVirtualRepo(files: VirtualRepo, opts: VerifyRepoOptions = {}): VerifyV2Result {
  const { base, ...rest } = opts;
  return verifyV2(parseV2Workspace(files, rest), {
    ...rest,
    ...(base ? { base: parseV2Workspace(base, rest) } : {}),
  });
}
