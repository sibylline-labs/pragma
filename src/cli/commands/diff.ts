/**
 * `pragma diff` — computes and renders architecture diffs:
 *   - `pragma diff <delta.json>`                (baseline -> target)
 *   - `pragma diff <delta.json> --rendered <g>` (target vs rendered gate)
 *   - `pragma diff <left.json> <right.json>`    (graph-to-graph diff)
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PragmaCliError } from "../../contracts/errors";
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
  renderDiffMermaid,
  sha256Hex,
  type FileRef,
} from "../../core/graph/index";

function readCheckedFile(pathArg: string): { readonly abs: string; readonly bytes: string; readonly ref: FileRef } {
  const abs = resolve(process.cwd(), pathArg);
  const bytes = readFileSync(abs, "utf8");
  return { abs, bytes, ref: { file: pathArg, sha256: sha256Hex(bytes) } };
}

export async function runDiffCommand(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      format: { type: "string", default: "text" },
      rendered: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: true,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma diff <delta.json | left.json> [right.json] [--rendered <graph.json>] [--format text|json|mermaid]\n",
    );
    return 0;
  }
  if (values.format !== "text" && values.format !== "json" && values.format !== "mermaid") {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --format "${values.format}" for pragma diff`,
      fix: "use --format text, --format json, or --format mermaid",
    });
  }
  if (positionals.length < 1 || positionals.length > 2) {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: "pragma diff expects <delta.json> or <left.json> <right.json>",
    });
  }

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
      if (values.format === "json") {
        const payload = graphDiffPayload(gated.body, first.ref, renderedFile.ref, [renderedFile.ref]);
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else if (values.format === "mermaid") {
        process.stdout.write(renderDiffMermaid(gated.body, target));
      } else {
        process.stdout.write(formatDiffText(gated.body));
      }
      return gated.failed ? 1 : 0;
    }

    const body = diffGraphs(baseline, target);
    const leftRef: FileRef = { file: delta.baseline.file, sha256: sha256Hex(baselineBytes) };
    if (values.format === "json") {
      process.stdout.write(`${JSON.stringify(graphDiffPayload(body, leftRef, first.ref), null, 2)}\n`);
    } else if (values.format === "mermaid") {
      process.stdout.write(renderDiffMermaid(body, target));
    } else {
      process.stdout.write(formatDiffText(body));
    }
    return 0;
  }

  const second = readCheckedFile(positionals[1]!);
  const secondRaw = parseJsonFile(second.bytes, positionals[1]!);
  const leftGraph = parseGraphFile(firstRaw, positionals[0]!);
  const rightGraph = parseGraphFile(secondRaw, positionals[1]!);
  const body = diffGraphs(leftGraph, rightGraph);

  if (values.format === "json") {
    process.stdout.write(`${JSON.stringify(graphDiffPayload(body, first.ref, second.ref), null, 2)}\n`);
  } else if (values.format === "mermaid") {
    process.stdout.write(renderDiffMermaid(body, rightGraph));
  } else {
    process.stdout.write(formatDiffText(body));
  }
  return 0;
}
