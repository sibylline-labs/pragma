/**
 * `pragma diff` — computes and renders architecture diffs:
 *   - `pragma diff <delta.json>`                (baseline -> target)
 *   - `pragma diff <delta.json> --rendered <g>` (target vs rendered gate)
 *   - `pragma diff <left.json> <right.json>`    (graph-to-graph diff)
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PragmaCliError } from "../../contracts/errors";
import type { Node } from "../../contracts/graph-schema";
import {
  applyDelta,
  checkBaselineSha,
  diffGraphs,
  formatDiffText,
  gateDiff,
  graphDiffPayload,
  isGraphTargetDocument,
  measurementOf,
  parseGraphFile,
  parseGraphTarget,
  parseJsonFile,
  renderDiffHtml,
  renderDiffMermaid,
  sha256Hex,
  type FileRef,
} from "../../core/graph/index";
import { formatDiffLinearExtension } from "../../core/linear-extension/index";
import { checkEntrypointPosture, type PostureReport } from "../../core/policy/posture";
import type { GraphIngest } from "../../contracts/graph-schema";
import { getGitSha } from "../../io/git";

const HEX_SHA_40 = /^[0-9a-f]{40}$/i;

function readCheckedFile(pathArg: string): { readonly abs: string; readonly bytes: string; readonly ref: FileRef } {
  const abs = resolve(process.cwd(), pathArg);
  const bytes = readFileSync(abs, "utf8");
  return { abs, bytes, ref: { file: pathArg, sha256: sha256Hex(bytes) } };
}

function mergeContextNodes(
  left: { readonly nodes: readonly Node[] },
  right: { readonly nodes: readonly Node[] },
): { readonly nodes: readonly Node[] } {
  const byId = new Map<string, Node>();
  for (const n of left.nodes) byId.set(n.id, n);
  for (const n of right.nodes) byId.set(n.id, n);
  return { nodes: [...byId.values()] };
}

/** Entrypoint posture lines appended to the text diff: blocking regressions, then notices. */
function postureText(r: PostureReport): string {
  const lines = [
    ...r.blocking.map((f) => `  ! ${f.rule} ${f.message}`),
    ...r.notices.map((f) => `  ? ${f.rule} ${f.message}`),
  ];
  return lines.length === 0 ? "" : `posture:\n${lines.join("\n")}\n`;
}

function withPosture(payload: object, left: GraphIngest, right: GraphIngest): object {
  return { ...payload, posture: checkEntrypointPosture(left, right) };
}

function emitOutput(output: string, format: string, outPath: string | undefined): void {
  if (outPath) {
    const absOut = resolve(process.cwd(), outPath);
    writeFileSync(absOut, output, "utf8");
    process.stderr.write(`wrote ${format} diff to ${outPath}\n`);
  } else {
    process.stdout.write(output);
  }
}

export async function runDiffCommand(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      format: { type: "string", default: "text" },
      rendered: { type: "string" },
      sha: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: true,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma diff <delta.json | left.json> [right.json] [--rendered <graph.json>] [--format text|json|mermaid|html|linear-extension] [--out <file>] [--sha <40-hex>]\n",
    );
    return 0;
  }
  if (
    values.format !== "text" &&
    values.format !== "json" &&
    values.format !== "mermaid" &&
    values.format !== "html" &&
    values.format !== "linear-extension"
  ) {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --format "${values.format}" for pragma diff`,
      fix: "use --format text, --format json, --format mermaid, --format html, or --format linear-extension",
    });
  }
  if (values.sha !== undefined && !HEX_SHA_40.test(values.sha)) {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `invalid --sha "${values.sha}" (expected 40-character hexadecimal commit SHA)`,
      fix: "pass a full 40-character hexadecimal commit SHA or omit --sha",
    });
  }
  if (positionals.length < 1 || positionals.length > 2) {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: "pragma diff expects <delta.json> or <left.json> <right.json>",
    });
  }

  const commitSha =
    values.format === "linear-extension"
      ? (values.sha?.toLowerCase() ?? getGitSha(process.cwd()) ?? undefined)
      : undefined;

  const first = readCheckedFile(positionals[0]!);
  const firstRaw = parseJsonFile(first.bytes, positionals[0]!);

  if (positionals.length === 1) {
    if (!isGraphTargetDocument(firstRaw)) {
      throw new PragmaCliError({
        slug: "cli-usage",
        what: "single-file pragma diff expects a target delta JSON (pragma.graph-target / eris.graph-target)",
        fix: "pass a second graph JSON file to diff two graphs, or pass a target.delta.json",
      });
    }
    const delta = parseGraphTarget(firstRaw);
    const baselinePath = resolve(dirname(first.abs), delta.baseline.file);
    const baselineBytes = readFileSync(baselinePath, "utf8");
    checkBaselineSha(baselineBytes, delta.baseline.sha256, delta.baseline.file);
    const baseline = parseGraphFile(parseJsonFile(baselineBytes, delta.baseline.file), delta.baseline.file);
    const target = applyDelta(baseline, delta);

    if (values.rendered) {
      const renderedFile = readCheckedFile(values.rendered);
      const renderedRaw = parseJsonFile(renderedFile.bytes, values.rendered);
      const renderedGraph = parseGraphFile(renderedRaw, values.rendered);
      const unmeasured = measurementOf(renderedRaw);
      const gated = gateDiff(target, [{ graph: renderedGraph, file: values.rendered, unmeasured }], {
        baseline,
        kinds: delta.baseline.kinds,
        scoped: (delta.baseline.seams?.length ?? 0) > 0,
      });
      let output: string;
      if (values.format === "json") {
        const payload = graphDiffPayload(gated.body, first.ref, renderedFile.ref, [renderedFile.ref]);
        output = `${JSON.stringify(payload, null, 2)}\n`;
      } else if (values.format === "mermaid") {
        output = renderDiffMermaid(gated.body, target);
      } else if (values.format === "html") {
        output = renderDiffHtml(gated.body, target, renderedGraph);
      } else if (values.format === "linear-extension") {
        const ctx = mergeContextNodes(target, renderedGraph);
        output = `${formatDiffLinearExtension(gated.body, { contextGraph: ctx, sha: commitSha })}\n`;
      } else {
        output = formatDiffText(gated.body);
      }
      emitOutput(output, values.format, values.out);
      return gated.failed ? 1 : 0;
    }

    const body = diffGraphs(baseline, target);
    const leftRef: FileRef = { file: delta.baseline.file, sha256: sha256Hex(baselineBytes) };
    let output: string;
    if (values.format === "json") {
      output = `${JSON.stringify(withPosture(graphDiffPayload(body, leftRef, first.ref), baseline, target), null, 2)}\n`;
    } else if (values.format === "mermaid") {
      output = renderDiffMermaid(body, target);
    } else if (values.format === "html") {
      output = renderDiffHtml(body, baseline, target);
    } else if (values.format === "linear-extension") {
      const ctx = mergeContextNodes(baseline, target);
      output = `${formatDiffLinearExtension(body, { contextGraph: ctx, sha: commitSha })}\n`;
    } else {
      output = formatDiffText(body) + postureText(checkEntrypointPosture(baseline, target));
    }
    emitOutput(output, values.format, values.out);
    return 0;
  }

  const second = readCheckedFile(positionals[1]!);
  const secondRaw = parseJsonFile(second.bytes, positionals[1]!);
  const leftGraph = parseGraphFile(firstRaw, positionals[0]!);
  const rightGraph = parseGraphFile(secondRaw, positionals[1]!);
  const body = diffGraphs(leftGraph, rightGraph);

  let output: string;
  if (values.format === "json") {
    output = `${JSON.stringify(withPosture(graphDiffPayload(body, first.ref, second.ref), leftGraph, rightGraph), null, 2)}\n`;
  } else if (values.format === "mermaid") {
    output = renderDiffMermaid(body, rightGraph);
  } else if (values.format === "html") {
    output = renderDiffHtml(body, leftGraph, rightGraph);
  } else if (values.format === "linear-extension") {
    const ctx = mergeContextNodes(leftGraph, rightGraph);
    output = `${formatDiffLinearExtension(body, { contextGraph: ctx, sha: commitSha })}\n`;
  } else {
    output = formatDiffText(body) + postureText(checkEntrypointPosture(leftGraph, rightGraph));
  }
  emitOutput(output, values.format, values.out);
  return 0;
}
