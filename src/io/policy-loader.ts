/**
 * Discovers, loads, and validates boundary policies from YAML, JSON, or static
 * TypeScript files (`pragma.boundaries.{yaml,yml,json,ts}`), plus source reader
 * for `forbiddenImports` rules.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { PragmaCliError } from "../contracts/errors";
import {
  normalizeBoundaryPolicy,
  type BoundaryPolicy,
  type ForbiddenImportRule,
} from "../contracts/policy-schema";
import { canonPath } from "../core/graph/read-scope";
import type { SourceFile } from "../core/policy/imports";
import { evaluateStaticTsPolicy } from "./ts-static-eval";

export const DEFAULT_POLICY_FILES = [
  "pragma.boundaries.yaml",
  "pragma.boundaries.yml",
  "pragma.boundaries.json",
  "pragma.boundaries.ts",
] as const;

export function discoverPolicyFile(rootDir: string, explicitPath?: string): string {
  const absRoot = resolve(rootDir);
  if (explicitPath) {
    const abs = resolve(absRoot, explicitPath);
    if (!existsSync(abs)) {
      throw new PragmaCliError({
        slug: "policy-not-found",
        what: `boundary policy file not found: ${explicitPath}`,
        fix: "check the --policy path or create pragma.boundaries.yaml",
      });
    }
    return abs;
  }
  for (const name of DEFAULT_POLICY_FILES) {
    const abs = join(absRoot, name);
    if (existsSync(abs)) return abs;
  }
  throw new PragmaCliError({
    slug: "policy-not-found",
    what: `no boundary policy found under ${absRoot}`,
    fix: `create ${DEFAULT_POLICY_FILES[0]} or pass --policy <file>`,
  });
}

export function parsePolicyText(text: string, filePath: string): BoundaryPolicy {
  const ext = extname(filePath).toLowerCase();
  let raw: unknown;
  try {
    if (ext === ".yaml" || ext === ".yml") raw = parseYaml(text);
    else if (ext === ".json") raw = JSON.parse(text);
    else if (ext === ".ts" || ext === ".mts" || ext === ".cts") raw = evaluateStaticTsPolicy(text, filePath);
    else {
      throw new PragmaCliError({
        slug: "policy-invalid",
        what: `unsupported policy file extension "${ext}" (${filePath})`,
        fix: "use .yaml, .yml, .json, or .ts",
      });
    }
  } catch (err) {
    if (err instanceof PragmaCliError) throw err;
    throw new PragmaCliError({
      slug: "policy-invalid",
      what: `failed to parse boundary policy ${filePath}: ${(err as Error).message}`,
    });
  }

  try {
    return normalizeBoundaryPolicy(raw);
  } catch (err) {
    throw new PragmaCliError({
      slug: "policy-invalid",
      what: `invalid boundary policy schema in ${filePath}: ${(err as Error).message}`,
    });
  }
}

export function loadBoundaryPolicy(rootDir: string, explicitPath?: string): {
  readonly file: string;
  readonly policy: BoundaryPolicy;
} {
  const abs = discoverPolicyFile(rootDir, explicitPath);
  const text = readFileSync(abs, "utf8");
  return { file: abs, policy: parsePolicyText(text, abs) };
}

const DEFAULT_EXT_RE = /\.[cm]?[jt]sx?$/;

export function readForbiddenImportSources(
  rootDir: string,
  rules: readonly ForbiddenImportRule[],
): SourceFile[] {
  const absRoot = resolve(rootDir);
  const seen = new Set<string>();
  const out: SourceFile[] = [];

  for (const rule of rules) {
    const dirRel = canonPath(rule.sourceDir);
    const absDir = resolve(absRoot, dirRel);
    if (!existsSync(absDir)) continue;
    const extList = rule.extensions?.map((e) => (e.startsWith(".") ? e : `.${e}`));
    const entries = readdirSync(absDir, { recursive: true }) as string[];
    for (const rel of entries) {
      const posixRel = rel.replace(/\\/g, "/");
      const matchesExt = extList
        ? extList.some((e) => posixRel.endsWith(e))
        : DEFAULT_EXT_RE.test(posixRel);
      if (!matchesExt) continue;
      const fullRel = dirRel ? `${dirRel}/${posixRel}` : posixRel;
      if (seen.has(fullRel)) continue;
      seen.add(fullRel);
      const absFile = join(absDir, rel);
      try {
        out.push({ path: fullRel, text: readFileSync(absFile, "utf8") });
      } catch {
        // Skip directories matching extension patterns
      }
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}
