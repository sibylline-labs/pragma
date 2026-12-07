/**
 * `pragma graph` — assembles the code-derived architecture graph and emits
 * JSON (`GraphIngest` 0.7.0), Mermaid flowchart, or self-contained interactive HTML.
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { PragmaCliError } from "../../contracts/errors";
import { assembleGraph, renderGraphHtml, renderGraphMermaid } from "../../core/graph/index";
import { loadEstate } from "../../io/workspace";

export async function runGraphCommand(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cwd: { type: "string" },
      format: { type: "string", default: "json" },
      "include-keys": { type: "boolean", default: false },
      direction: { type: "string", default: "LR" },
      out: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma graph [--cwd <dir>] [--format json|mermaid|html] [--include-keys] [--direction LR|TB] [--out <file>]\n",
    );
    return 0;
  }
  if (values.format !== "json" && values.format !== "mermaid" && values.format !== "html") {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --format "${values.format}" for pragma graph`,
      fix: "use --format json, --format mermaid, or --format html",
    });
  }
  if (values.direction !== "LR" && values.direction !== "TB") {
    throw new PragmaCliError({
      slug: "cli-usage",
      what: `unsupported --direction "${values.direction}"`,
      fix: "use --direction LR or --direction TB",
    });
  }

  const estate = loadEstate(values.cwd ?? process.cwd());
  const graph = assembleGraph({
    manifests: estate.manifests,
    lifted: estate.lifted,
    wranglers: estate.wranglers,
    repo: estate.repo,
    commitSha: estate.commitSha,
  });

  let output: string;
  if (values.format === "json") {
    output = `${JSON.stringify(graph, null, 2)}\n`;
  } else if (values.format === "mermaid") {
    output = renderGraphMermaid(graph, {
      direction: values.direction,
      includeConfigKeys: values["include-keys"],
    });
  } else {
    output = renderGraphHtml(graph);
  }

  if (values.out) {
    const absOut = resolve(process.cwd(), values.out);
    writeFileSync(absOut, output, "utf8");
    process.stderr.write(`wrote ${values.format} graph to ${values.out}\n`);
  } else {
    process.stdout.write(output);
  }
  return 0;
}
