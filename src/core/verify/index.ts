/**
 * Unified verifier entrypoint running all static gates (G-Boundary, G-Mint,
 * G-Trust, G-Contract, G-Coherence) plus optional G-Posture diff against a base graph.
 * Zero I/O.
 */

import { compareCodepoints } from "../../contracts/errors";
import type {
  GraphV1,
  V1EdgePinStatus,
  V1Finding,
  V1Observations,
  V1PinCache,
} from "../../contracts/index";
import type { AssembledV1 } from "../graph/assemble";
import type { ParsedWorkspaceV1 } from "../parse/ir";
import { verifyBoundary } from "./boundary";
import { verifyCoherence } from "./coherence";
import { verifyContract, verifyContractWithPins, type ContractVerifyOptions, type ContractVerifyResult } from "./contract";
import { verifyMint } from "./mint";
import { diffV1Graphs, type EntityChange, type FieldDelta, type GraphV1Diff } from "./posture";
import { findUnanchoredExternalPaths, verifyTrust, type UnanchoredReach } from "./trust";

export { verifyBoundary } from "./boundary";
export { verifyCoherence } from "./coherence";
export { verifyContract, verifyContractWithPins, type ContractVerifyOptions, type ContractVerifyResult } from "./contract";
export { verifyMint } from "./mint";
export { diffV1Graphs, type EntityChange, type FieldDelta, type GraphV1Diff } from "./posture";
export { findUnanchoredExternalPaths, verifyTrust, type UnanchoredReach } from "./trust";

export interface VerifyOptions {
  readonly observations?: V1Observations;
  readonly baseGraph?: GraphV1;
  readonly pinCache?: V1PinCache;
  readonly strict?: boolean;
  /** Clock for anchor freshness. Defaults to the current time. */
  readonly nowMs?: number;
}

export interface VerifyResult {
  readonly findings: readonly V1Finding[];
  readonly errors: readonly V1Finding[];
  readonly warnings: readonly V1Finding[];
  readonly pinStatuses: readonly V1EdgePinStatus[];
  readonly diff?: GraphV1Diff;
}

function sortFindings(list: readonly V1Finding[]): V1Finding[] {
  return [...list].sort(
    (a, b) =>
      compareCodepoints(a.gate, b.gate) ||
      compareCodepoints(a.file, b.file) ||
      a.line - b.line ||
      compareCodepoints(a.slug, b.slug) ||
      compareCodepoints(a.symbol, b.symbol),
  );
}

/** Run all 5 single-snapshot gates, and G-Posture as well when `baseGraph` is provided. */
export function verifyV1(
  workspace: ParsedWorkspaceV1,
  assembled: AssembledV1,
  opts: VerifyOptions = {},
): VerifyResult {
  const contractRes = verifyContractWithPins(workspace, assembled, {
    ...(opts.pinCache !== undefined && { pinCache: opts.pinCache }),
    ...(opts.strict !== undefined && { strict: opts.strict }),
  });
  const all: V1Finding[] = [
    ...verifyBoundary(workspace, assembled),
    ...verifyMint(assembled, workspace.parseFindings),
    ...verifyTrust(assembled, opts.nowMs),
    ...contractRes.findings,
    ...verifyCoherence(assembled, opts.observations),
  ];

  let diff: GraphV1Diff | undefined;
  if (opts.baseGraph) {
    diff = diffV1Graphs(opts.baseGraph, assembled.graph, workspace.parseFindings);
    all.push(...diff.findings);
  } else {
    all.push(...workspace.parseFindings.filter((f) => f.gate === "G-Posture"));
  }

  const findings = sortFindings(all);
  return {
    findings,
    errors: findings.filter((f) => f.tier === "error"),
    warnings: findings.filter((f) => f.tier === "warn"),
    pinStatuses: contractRes.pinStatuses,
    ...(diff ? { diff } : {}),
  };
}
