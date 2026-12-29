/**
 * ast-grep rule files an archetype attaches. The kernel runs nothing: `astGrepPlan` says
 * what to run and where, a host runs it, and `verifyAstGrep` judges the hits it returns.
 */

import { isWithin } from "../paths";
import type { V2Workspace } from "../ir";
import { VerifyContext } from "./context";

/** One rule file to run over one service's directory. */
export interface AstGrepScan {
  readonly service: string;
  /** Repository-relative directory, `""` for the root. */
  readonly dir: string;
  /** The reference as the archetype wrote it. */
  readonly rule: string;
}

/** One match, with `file` relative to the repository root and `line` counted from 1. */
export interface AstGrepHit {
  readonly rule: string;
  readonly ruleId: string;
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export function astGrepPlan(ws: V2Workspace): readonly AstGrepScan[] {
  const ctx = new VerifyContext(ws, undefined, 0);
  return ctx.services.flatMap(({ service, archetype }) =>
    (archetype?.ast?.astGrepRules ?? []).map((rule) => ({ service: service.name, dir: service.dir, rule })));
}

export function verifyAstGrep(ctx: VerifyContext, hits: readonly AstGrepHit[]): void {
  for (const hit of hits) {
    // The deepest service owns a file; a rule its archetype does not list does not apply to it.
    const owner = ctx.services
      .filter((s) => isWithin(hit.file, s.service.dir))
      .sort((a, b) => a.service.dir.length - b.service.dir.length)
      .pop();
    if (!owner?.archetype?.ast?.astGrepRules?.includes(hit.rule)) continue;
    ctx.emit({
      gate: "G-Archetype", slug: "arch-ast-rule-violation", service: owner.service.name, symbol: hit.ruleId,
      message: `${owner.archetype.name} '${owner.service.name}': ${hit.message} (${hit.ruleId})`,
    }, { file: hit.file, line: hit.line }, owner.mode);
  }
}
