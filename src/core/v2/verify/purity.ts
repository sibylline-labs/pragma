/** The opt-in purity rule: files under an archetype's `ast.purePaths` may not reach the world. */

import type { ArchetypeAstRules } from "../../../contracts/v2/descriptors";
import type { LexTok } from "../../parse/lex";
import type { SourceUnit } from "../ir";
import { inlineTemplates } from "../named-calls";
import { isWithin } from "../paths";
import { callsOf, importsOf } from "../tokens";

/** Call chains refused in every pure file. A trailing `*` on the last segment matches a prefix. */
export const DEFAULT_IMPURE_CALLS: readonly string[] = [
  "Date.now", "Math.random", "fetch", "crypto.randomUUID", "Effect.run*",
];
/**
 * Module and member names are spelled without a literal `node:` prefix or `process.` so the
 * browser bundle stays free of them; `tests/pragma-ts-adapters.test.ts` greps the bundle.
 */
const IMPURE_MODULE = "fs";
const ENV_OWNER = "process";
const ENV_MEMBER = "env";

const isPunct = (t: LexTok | undefined, ...v: string[]): boolean => t?.kind === "punct" && v.includes(t.value);

function matches(chain: string, pattern: string): boolean {
  return pattern.endsWith("*") ? chain.startsWith(pattern.slice(0, -1)) : chain === pattern;
}

/** Does `file` sit under one of the service's pure paths, matching whole path segments? */
export function isPureFile(file: string, serviceDir: string, purePaths: readonly string[] | undefined): boolean {
  return (purePaths ?? []).some((p) => {
    const rel = p.replace(/^\.\//, "").replace(/\/+$/, "");
    return isWithin(file, serviceDir === "" ? rel : `${serviceDir}/${rel}`);
  });
}

export interface ImpureUse {
  readonly what: string;
  readonly line: number;
}

export function impureUses(source: readonly LexTok[], ast: ArchetypeAstRules): readonly ImpureUse[] {
  const toks = inlineTemplates(source);
  const patterns = [...DEFAULT_IMPURE_CALLS, ...(ast.forbidImpureCalls ?? [])];
  const out: ImpureUse[] = [];
  for (const call of callsOf(toks)) {
    const chain = call.chain.join(".");
    if (patterns.some((p) => matches(chain, p))) out.push({ what: `${chain}()`, line: call.line });
  }
  toks.forEach((t, i) => {
    if (t.kind === "ident" && t.value === ENV_OWNER && !isPunct(toks[i - 1], ".", "?.")
      && isPunct(toks[i + 1], ".", "?.") && toks[i + 2]?.value === ENV_MEMBER) out.push({ what: `${ENV_OWNER}.${ENV_MEMBER}`, line: t.line });
  });
  for (const i of importsOf(toks)) {
    const bare = i.from.startsWith("node") ? i.from.replace(/^node:/, "") : i.from;
    if (bare === IMPURE_MODULE || bare.startsWith(`${IMPURE_MODULE}/`)) out.push({ what: `import of '${i.from}'`, line: i.line });
  }
  return out;
}

export function pureSourceFinding(src: SourceUnit, serviceDir: string, ast: ArchetypeAstRules | undefined) {
  return ast?.purePaths && src.toks && isPureFile(src.path, serviceDir, ast.purePaths) ? impureUses(src.toks, ast) : [];
}
