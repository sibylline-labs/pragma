/**
 * `pragma push` — optional HTTP ingest client posting assembled `GraphIngest`
 * to an explicitly configured URL.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { assembleGraph, parseGraphFile, parseJsonFile } from "../../core/graph/index";
import { pushGraph, resolvePushConfig } from "../../io/push";
import { loadEstate } from "../../io/workspace";

export async function runPushCommand(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      cwd: { type: "string" },
      url: { type: "string" },
      "token-env": { type: "string" },
      graph: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    process.stdout.write(
      "Usage: pragma push [--cwd <dir>] [--url <https://...>] [--token-env <VAR>] [--graph <file>]\n",
    );
    return 0;
  }

  let manifestUrl: string | undefined;
  let graph;
  if (values.graph) {
    const abs = resolve(values.cwd ?? process.cwd(), values.graph);
    graph = parseGraphFile(parseJsonFile(readFileSync(abs, "utf8"), values.graph), values.graph);
  } else {
    const estate = loadEstate(values.cwd ?? process.cwd());
    manifestUrl = estate.manifests.find((m) => m.isRoot)?.manifest.registry?.url;
    graph = assembleGraph({
      manifests: estate.manifests,
      lifted: estate.lifted,
      wranglers: estate.wranglers,
      repo: estate.repo,
      commitSha: estate.commitSha,
    });
  }

  const config = resolvePushConfig({
    cliUrl: values.url,
    manifestUrl,
    tokenEnv: values["token-env"],
  });
  const res = await pushGraph(graph, config);
  process.stdout.write(
    `${JSON.stringify({ ok: true, status: res.status, url: res.url, nodes: graph.nodes.length, edges: graph.edges.length })}\n`,
  );
  return 0;
}
