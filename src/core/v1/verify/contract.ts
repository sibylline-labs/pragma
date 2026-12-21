/**
 * Verifier 4: G-Contract
 * Checks target door existence, input/output object matching, `@ver` version
 * alignment, wire-envelope matching across sync RPC/BFF edges and async
 * `producer -> queue -> consumer` hops, plus object-scoped cross-repo pin
 * degradation (`unchanged-at-pin` locally vs strict fail-closed in CI). Zero I/O.
 */

import {
  isQueueResSrn,
  isSrnKind,
  srnOwner,
  srnVersionOf,
  stripSrnVersion,
  type V1CallEdge,
  type V1EdgePinStatus,
  type V1Finding,
  type V1Node,
  type V1PinCache,
  type V1PinCacheEntry,
} from "../../../contracts/v1/index";
import type { AssembledV1 } from "../graph/assemble";
import type { ParsedWorkspaceV1 } from "../parse/ir";

export interface ContractVerifyOptions {
  readonly pinCache?: V1PinCache;
  readonly strict?: boolean;
}

export interface ContractVerifyResult {
  readonly findings: readonly V1Finding[];
  readonly pinStatuses: readonly V1EdgePinStatus[];
}

function checkContractPair(
  callerEdge: V1CallEdge,
  targetDoor: Pick<V1Node, "id" | "accepts" | "returns" | "envelope" | "open">,
  inObjs: readonly string[],
  outObjs: readonly string[],
  findings: V1Finding[],
  viaLabel: string,
): void {
  const decl = callerEdge.declarations[0];
  const file = decl?.path ?? "<unknown>";
  const line = decl?.line ?? 1;
  const symbol = decl?.symbol ?? callerEdge.id;

  const accepts = targetDoor.accepts ?? [];
  const acceptsExact = new Set(accepts);
  const acceptsByUnversioned = new Map<string, string[]>();
  for (const a of accepts) {
    const key = stripSrnVersion(a);
    const list = acceptsByUnversioned.get(key) ?? [];
    list.push(a);
    acceptsByUnversioned.set(key, list);
  }

  if (inObjs.length === 0 && accepts.length > 0 && !callerEdge.open && !targetDoor.open) {
    findings.push({
      gate: "G-Contract", slug: "contract-in-mismatch", tier: "error", file, line, symbol,
      message: `${viaLabel} sends no input objects, but door '${targetDoor.id}' expects [${accepts.join(", ")}]`,
      fix: `Send one of [${accepts.join(", ")}] on '${callerEdge.id}'`,
    });
  }

  for (const sent of inObjs) {
    if (acceptsExact.has(sent)) continue;
    const sameUnver = acceptsByUnversioned.get(stripSrnVersion(sent));
    if (sameUnver && sameUnver.length > 0) {
      findings.push({
        gate: "G-Contract", slug: "contract-version-mismatch", tier: "error", file, line, symbol,
        message: `${viaLabel} sends '${sent}' (v${srnVersionOf(sent) ?? "unversioned"}) but door '${targetDoor.id}' accepts [${sameUnver.join(", ")}]`,
        fix: `Align object version between caller and '${targetDoor.id}'`,
      });
    } else if (accepts.length > 0) {
      findings.push({
        gate: "G-Contract", slug: "contract-in-mismatch", tier: "error", file, line, symbol,
        message: `${viaLabel} sends '${sent}' which is not accepted by door '${targetDoor.id}' (accepts: [${accepts.join(", ")}])`,
        fix: `Send an accepted state for '${targetDoor.id}' or update the door's \`accepts\` contract`,
      });
    }
  }

  if (targetDoor.returns !== undefined) {
    const retExact = new Set(targetDoor.returns);
    const retByUnver = new Map<string, string[]>();
    for (const r of targetDoor.returns) {
      const key = stripSrnVersion(r);
      const list = retByUnver.get(key) ?? [];
      list.push(r);
      retByUnver.set(key, list);
    }
    for (const expected of outObjs) {
      if (retExact.has(expected)) continue;
      const sameUnver = retByUnver.get(stripSrnVersion(expected));
      if (sameUnver && sameUnver.length > 0) {
        findings.push({
          gate: "G-Contract", slug: "contract-version-mismatch", tier: "error", file, line, symbol,
          message: `${viaLabel} expects return '${expected}' but door '${targetDoor.id}' returns [${sameUnver.join(", ")}]`,
          fix: `Align return object version between caller and '${targetDoor.id}'`,
        });
      } else {
        findings.push({
          gate: "G-Contract", slug: "contract-out-mismatch", tier: "error", file, line, symbol,
          message: `${viaLabel} expects return '${expected}' not declared in door '${targetDoor.id}' returns [${targetDoor.returns.join(", ")}]`,
          fix: `Align client return type with '${targetDoor.id}' returns contract`,
        });
      }
    }
  }

  if (callerEdge.envelope !== targetDoor.envelope) {
    if (
      callerEdge.envelope &&
      targetDoor.envelope &&
      stripSrnVersion(callerEdge.envelope) === stripSrnVersion(targetDoor.envelope)
    ) {
      findings.push({
        gate: "G-Contract", slug: "contract-version-mismatch", tier: "error", file, line, symbol,
        message: `${viaLabel} uses envelope '${callerEdge.envelope}' but door '${targetDoor.id}' uses '${targetDoor.envelope}'`,
        fix: `Upgrade/align wire envelope version on both sides of '${targetDoor.id}'`,
      });
    } else if (callerEdge.envelope || targetDoor.envelope) {
      findings.push({
        gate: "G-Contract", slug: "contract-envelope-mismatch", tier: "error", file, line, symbol,
        message: `${viaLabel} envelope '${callerEdge.envelope ?? "<none>"}' does not match door '${targetDoor.id}' envelope '${targetDoor.envelope ?? "<none>"}'`,
        fix: `Use the same @pragma:wire envelope on both caller and '${targetDoor.id}'`,
      });
    }
  }
}

function allObjectsUnchangedAtPin(edge: V1CallEdge, entry: V1PinCacheEntry): boolean {
  const referenced = [...new Set([...edge.in, ...edge.out])];
  if (referenced.length === 0) return false;
  return referenced.every((srn) => {
    const rec = entry.objects[srn] ?? entry.objects[stripSrnVersion(srn)];
    return rec !== undefined && rec.sha256.toLowerCase() === rec.pinned_sha256.toLowerCase();
  });
}

function evaluatePinnedRemoteEdge(
  edge: V1CallEdge,
  pinEntry: V1PinCacheEntry | undefined,
  strict: boolean,
  findings: V1Finding[],
  pinStatuses: V1EdgePinStatus[],
): void {
  const decl = edge.declarations[0];
  const file = decl?.path ?? "<unknown>";
  const line = decl?.line ?? 1;
  const symbol = decl?.symbol ?? edge.id;
  const pin = edge.pin!;

  if (pinEntry?.reachable) {
    checkContractPair(
      edge,
      {
        id: edge.to,
        accepts: pinEntry.accepts,
        returns: pinEntry.returns,
        envelope: pinEntry.envelope,
      },
      edge.in,
      edge.out,
      findings,
      `Pinned cross-repo edge '${edge.id}'@${pin}`,
    );
    pinStatuses.push({ edgeId: edge.id, door: edge.to, pin, status: "pinned", detail: `verified at pin '${pin}'` });
    return;
  }

  if (pinEntry && allObjectsUnchangedAtPin(edge, pinEntry)) {
    pinStatuses.push({
      edgeId: edge.id,
      door: edge.to,
      pin,
      status: "unchanged-at-pin",
      detail: `remote pin '${pin}' unreachable; cached object digest(s) unchanged at pin`,
    });
    if (strict) {
      findings.push({
        gate: "G-Contract", slug: "contract-pin-unmeasured", tier: "error", file, line, symbol,
        message: `Strict mode rejects degraded remote pin '${pin}' on '${edge.id}' (cached objects unchanged-at-pin, remote unreachable)`,
        fix: `Verify remote pin '${pin}' online before running with --strict`,
      });
    }
    return;
  }

  pinStatuses.push({
    edgeId: edge.id,
    door: edge.to,
    pin,
    status: "unmeasured",
    detail: `remote pin '${pin}' unreachable and no matching object-scoped cache digest exists`,
  });
  findings.push({
    gate: "G-Contract",
    slug: "contract-pin-unmeasured",
    tier: strict ? "error" : "warn",
    file,
    line,
    symbol,
    message: `Cross-repo pin '${pin}' on '${edge.id}' is unmeasured (remote unreachable and object digests not cached at pin)`,
    fix: `Populate or refresh the pin cache for '${edge.to}'@${pin}, or rerun locally without --strict`,
  });
}

export function verifyContractWithPins(
  workspace: ParsedWorkspaceV1,
  assembled: AssembledV1,
  opts: ContractVerifyOptions = {},
): ContractVerifyResult {
  const findings: V1Finding[] = [
    ...workspace.parseFindings.filter((f) => f.gate === "G-Contract"),
    ...assembled.assemblyFindings.filter((f) => f.gate === "G-Contract"),
  ];
  const pinStatuses: V1EdgePinStatus[] = [];
  const strict = opts.strict ?? false;
  const pinIndex = new Map<string, V1PinCacheEntry>();
  for (const entry of opts.pinCache?.entries ?? []) {
    pinIndex.set(`${entry.door}@${entry.pin}`, entry);
  }

  const workspaceServices = new Set(workspace.services);
  const declaredDoors = new Map<string, V1Node>();
  for (const n of assembled.graph.nodes) {
    if (n.kind === "door" && n.provenance === "authored") declaredDoors.set(n.id, n);
  }

  const callEdges = assembled.graph.edges.filter((e): e is V1CallEdge => e.type === "calls");
  const queueConsumersByQueue = new Map<string, V1CallEdge[]>();
  for (const e of callEdges) {
    if (isQueueResSrn(e.from)) {
      const list = queueConsumersByQueue.get(e.from) ?? [];
      list.push(e);
      queueConsumersByQueue.set(e.from, list);
    }
  }

  for (const edge of callEdges) {
    if (isQueueResSrn(edge.from)) continue;

    if (isQueueResSrn(edge.to)) {
      for (const consEdge of queueConsumersByQueue.get(edge.to) ?? []) {
        const door = declaredDoors.get(consEdge.to);
        if (door) {
          checkContractPair(edge, door, edge.in, [], findings, `Queue producer '${edge.from}' -> '${edge.to}' -> '${door.id}'`);
        }
      }
      continue;
    }

    if (isSrnKind(edge.to, "door")) {
      const door = declaredDoors.get(edge.to);
      if (!door) {
        const targetSvc = srnOwner(edge.to);
        if (edge.pin && targetSvc && !workspaceServices.has(targetSvc)) {
          evaluatePinnedRemoteEdge(edge, pinIndex.get(`${edge.to}@${edge.pin}`), strict, findings, pinStatuses);
          continue;
        }
        const decl = edge.declarations[0];
        findings.push({
          gate: "G-Contract", slug: "contract-target-missing", tier: "error",
          file: decl?.path ?? "<unknown>", line: decl?.line ?? 1, symbol: decl?.symbol ?? edge.id,
          message: `Client edge '${edge.id}' targets undeclared door '${edge.to}'`,
          fix: `Declare '${edge.to}' via defineDoor(...) in service '${targetSvc ?? "<service>"}' or fix the target SRN`,
        });
        continue;
      }
      checkContractPair(edge, door, edge.in, edge.out, findings, `Client edge '${edge.id}'`);
    }
  }

  return { findings, pinStatuses };
}

export function verifyContract(
  workspace: ParsedWorkspaceV1,
  assembled: AssembledV1,
  opts: ContractVerifyOptions = {},
): V1Finding[] {
  return [...verifyContractWithPins(workspace, assembled, opts).findings];
}
