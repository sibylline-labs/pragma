/**
 * `pragma check` — enforces declarative boundary policies over the live code
 * graph, relative forbidden-import directories, and changed `target.delta.json` files.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PragmaCliError } from "../../contracts/errors";
import type { BoundaryPolicy } from "../../contracts/policy-schema";
import {
  applyDelta,
  assembleGraph,
  checkBaselineSha,
  parseGraphFile,
  parseGraphTarget,
  parseJsonFile,
} from "../../core/graph/index";
import { formatCheckLinearExtension } from "../../core/linear-extension/index";
import {
  checkEntrypointPosture,
  checkForbiddenImports,
  checkGraph,
  formatBoundaryReport,
  parseBoundaryGraph,
  type BoundarySourceResult,
} from "../../core/policy/index";
import { assembleBaseGraph } from "../../io/base-graph";
import { changedTargetDeltas, getGitSha } from "../../io/git";
import { loadBoundaryPolicy, readForbiddenImportSources } from "../../io/policy-loader";
import { loadEstate } from "../../io/workspace";

const HEX_SHA_40 = /^[0-9a-f]{40}$/i;

function judgeDeltaFile(
  rootDir: string,
  relOrAbsDelta: string,
  policy: BoundaryPolicy,
): BoundarySourceResult {
  const absDelta = resolve(rootDir, relOrAbsDelta);
  try {
    const deltaRaw = parseJsonFile(readFileSync(absDelta, "utf8"), relOrAbsDelta);
    const delta = parseGraphTarget(deltaRaw);
    const absBaseline = resolve(dirname(absDelta), delta.baseline.file);
    const baselineBytes = readFileSync(absBaseline, "utf8");
    checkBaselineSha(baselineBytes, delta.baseline.sha256, delta.baseline.file);
    const baseline = parseGraphFile(parseJsonFile(baselineBytes, delta.baseline.file), delta.baseline.file);
    const target = applyDelta(baseline, delta);
    return {
      source: relOrAbsDelta,
      findings: [
        ...checkGraph(parseBoundaryGraph(target), policy, { mode: "target" }),
        ...checkEntrypointPosture(baseline, target).blocking,
      ],
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      source: relOrAbsDelta,
      findings: [
        {
          rule: "delta-unapplied",
          subject: relOrAbsDelta,
          message: `target delta could not be applied: ${reason}`,
        },
      ],
    };
  }
}

export async function runCheckCommand(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cwd: { type: "string" },
      policy: { type: "string" },
      base: { type: "string" },
      graph: { type: "string" },
      delta: { type: "string" },
      format: { type: "string", default: "text" },
      sha: { type: "string" },
      "github-annotations": { type: "boolean", default: false },
      "wrangler-json": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma check [--cwd <dir>] [--wrangler-json <file>] [--policy <file>] [--base <ref>] [--graph <file>] [--delta <file>] [--format text|json|linear-extension] [--sha <40-hex>]\n",
    );
    return 0;
  }
  if (values.format !== "text" && values.format !== "json" && values.format !== "linear-extension") {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --format "${values.format}" for pragma check`,
      fix: "use --format text, --format json, or --format linear-extension",
    });
  }
  if (values.sha !== undefined && !HEX_SHA_40.test(values.sha)) {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `invalid --sha "${values.sha}" (expected 40-character hexadecimal commit SHA)`,
      fix: "pass a full 40-character hexadecimal commit SHA or omit --sha",
    });
  }

  const rootDir = resolve(values.cwd ?? process.cwd());
  const { policy } = loadBoundaryPolicy(rootDir, values.policy);
  const results: BoundarySourceResult[] = [];
  let detectedSha: string | null = null;

  if (values.graph) {
    const absGraph = resolve(rootDir, values.graph);
    const raw = parseJsonFile(readFileSync(absGraph, "utf8"), values.graph);
    results.push({
      source: values.graph,
      findings: checkGraph(parseBoundaryGraph(raw), policy, { mode: "code" }),
    });
  } else if (values.delta) {
    results.push(judgeDeltaFile(rootDir, values.delta, policy));
  } else {
    const estate = loadEstate(rootDir, { wranglerJson: values["wrangler-json"] });
    detectedSha = estate.commitSha;
    const rootManifest = estate.manifests.find((m) => m.isRoot);
    const effectivePolicy: BoundaryPolicy =
      policy.rootService === undefined && rootManifest
        ? { ...policy, rootService: rootManifest.manifest.service }
        : policy;
    const graph = assembleGraph({
      manifests: estate.manifests,
      lifted: estate.lifted,
      catalogues: estate.catalogues,
      descriptors: estate.descriptors.descriptors,
      doors: estate.doors.doors,
      wranglers: estate.wranglers,
      repo: estate.repo,
      commitSha: estate.commitSha,
    });
    results.push({
      source: "code",
      findings: checkGraph(parseBoundaryGraph(graph), effectivePolicy, { mode: "code" }),
    });

    if (effectivePolicy.forbiddenImports.length > 0) {
      const files = readForbiddenImportSources(rootDir, effectivePolicy.forbiddenImports);
      const importDirs = effectivePolicy.forbiddenImports.map((r) => r.sourceDir).join(", ");
      results.push({
        source: importDirs,
        findings: checkForbiddenImports(files, effectivePolicy.forbiddenImports),
      });
    }

    const explicitBase = (values.base ?? process.env.BASE_SHA ?? "").trim();
    const baseRef = explicitBase || "origin/main";
    const baseGraph = assembleBaseGraph(rootDir, baseRef);
    if (baseGraph !== null) {
      results.push({ source: `${baseRef}..HEAD`, findings: checkEntrypointPosture(baseGraph, graph).blocking });
    } else if (explicitBase !== "") {
      results.push({
        source: baseRef,
        findings: [{ rule: "delta-unchecked", subject: baseRef, message: "the base graph cannot be assembled, so entrypoint posture is unchecked" }],
      });
    }

    const changed = changedTargetDeltas(rootDir, baseRef);
    if (!changed.ok) {
      if (explicitBase !== "") {
        results.push({
          source: baseRef,
          findings: [
            {
              rule: "delta-unchecked",
              subject: baseRef,
              message: `changed deltas cannot be listed: ${changed.reason}`,
            },
          ],
        });
      }
    } else {
      for (const deltaPath of changed.deltas) {
        results.push(judgeDeltaFile(rootDir, deltaPath, effectivePolicy));
      }
    }
  }

  const total = results.reduce((sum, r) => sum + r.findings.length, 0);
  if (values.format === "json") {
    process.stdout.write(`${JSON.stringify({ ok: total === 0, total, results }, null, 2)}\n`);
    return total > 0 ? 1 : 0;
  }
  if (values.format === "linear-extension") {
    const commitSha = values.sha?.toLowerCase() ?? detectedSha ?? getGitSha(rootDir) ?? undefined;
    process.stdout.write(`${formatCheckLinearExtension(results, { sha: commitSha })}\n`);
    return total > 0 ? 1 : 0;
  }

  const gh = values["github-annotations"] || process.env.GITHUB_ACTIONS === "true";
  const report = formatBoundaryReport(results, { githubActions: gh });
  for (const line of report.lines) process.stdout.write(`${line}\n`);
  return report.total > 0 ? 1 : 0;
}
