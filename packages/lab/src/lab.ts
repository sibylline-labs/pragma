/** Runs each model through Pragma's own in-memory verifiers, before and after the fix. */

import { verifyVirtualRepo, verifyVirtualWorkflows, type VirtualRepo } from "../../../src/core/browser";
import { CEILING, LIMITS, type CeilingRow } from "./ceiling";
import { SCENARIOS, type Scenario } from "./scenarios";

/** Sunset dates are judged on this day, so a result never depends on when the lab runs. */
export const AS_OF = "2026-12-29";

export interface LabFinding {
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly fix: string;
}

export interface LabState {
  readonly status: "red" | "green";
  readonly findings: readonly LabFinding[];
  /** Properties Pragma cannot prove from source and asks a simulation test to prove. */
  readonly owed: readonly string[];
}

export interface ScenarioResult extends Pick<Scenario, "id" | "team" | "title" | "reported" | "model" | "sources" | "expect" | "ends"> {
  /** The fix: removed lines start with `- `, added ones with `+ `. */
  readonly change: { readonly file: string; readonly lines: readonly string[] };
  readonly vulnerable: LabState;
  readonly hardened: LabState;
  /** The vulnerable state shows the expected finding and no other, and the hardened state shows none. */
  readonly passed: boolean;
}

export interface LabReport {
  readonly schema: "pragma-lab-report@1";
  readonly asOf: string;
  readonly scenarios: readonly ScenarioResult[];
  readonly summary: { readonly total: number; readonly red: number; readonly green: number; readonly passed: boolean };
  readonly ceiling: readonly CeilingRow[];
  readonly limits: readonly string[];
}

/** Warnings count too: a hardened model has to be clean, not merely free of errors. */
export function check(files: VirtualRepo): LabState {
  const repo = verifyVirtualRepo(files, { nowMs: Date.parse(AS_OF) });
  const findings: LabFinding[] = [
    // An ast-grep finding names the rule that matched in `symbol`.
    ...repo.findings.map((f) => ({ ...f, rule: f.slug === "arch-ast-rule-violation" ? f.symbol : f.slug })),
    ...verifyVirtualWorkflows(files).map((f) => ({ ...f, rule: f.slug })),
  ].map(({ rule, file, line, message, fix }) => ({ rule, file, line, message, fix }));
  return {
    status: findings.length > 0 ? "red" : "green",
    findings,
    owed: repo.obligations.map((o) => `${o.kind} for ${o.subject}`),
  };
}

/** A line diff of the one file that changed, from the longest common subsequence. */
function changeOf({ vulnerable, hardened }: Scenario): ScenarioResult["change"] {
  const file = Object.keys(hardened).find((path) => vulnerable[path] !== hardened[path])!;
  const a = vulnerable[file]!.split("\n");
  const b = hardened[file]!.split("\n");
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const lines: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j === b.length || (i < a.length && common[i + 1]![j]! >= common[i]![j + 1]!)) lines.push(`- ${a[i++]}`);
    else lines.push(`+ ${b[j++]}`);
  }
  return { file, lines };
}

function runScenario(s: Scenario): ScenarioResult {
  const vulnerable = check(s.vulnerable);
  const hardened = check(s.hardened);
  const { id, team, title, reported, model, sources, expect, ends } = s;
  return {
    id, team, title, reported, model, sources, expect,
    change: changeOf(s),
    vulnerable, hardened, ends,
    passed: vulnerable.findings.length === 1 && vulnerable.findings[0]!.rule === expect && hardened.status === "green",
  };
}

export function runLab(only?: string): LabReport {
  const scenarios = SCENARIOS.filter((s) => only === undefined || s.id === only).map(runScenario);
  return {
    schema: "pragma-lab-report@1",
    asOf: AS_OF,
    scenarios,
    summary: {
      total: scenarios.length,
      red: scenarios.filter((s) => s.vulnerable.status === "red").length,
      green: scenarios.filter((s) => s.hardened.status === "green").length,
      passed: scenarios.length > 0 && scenarios.every((s) => s.passed),
    },
    ceiling: CEILING,
    limits: LIMITS,
  };
}
