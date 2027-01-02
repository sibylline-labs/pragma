/**
 * Command handlers (`lint`, `graph`, `check`, `diff`) for pragma 1.0.0-alpha1 CLI.
 */

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { GraphV1, V1Observations } from "../contracts/index";
import type { V2Workspace } from "../core/index";
import {
  assembleV1Graph,
  diffV1Graphs,
  renderV1DiffHtml,
  renderV1DiffJson,
  renderV1DiffMarkdown,
  renderV1DiffMermaid,
  renderV1DiffText,
  renderV1Html,
  renderV1Json,
  renderV1Mermaid,
  verifyV1,
  waiveSourceFindings,
} from "../core/index";
import {
  loadBaseRevision,
  loadV1GraphFile,
  loadV1Observations,
  loadV1PinCache,
  loadV1Workspace,
  loadV2Workspace,
  scanAstGrep,
} from "../io/index";
import { checkKernel, lintKernel, refuseYamlManifests, unreportedByKernel, withinOnly } from "./kernel";
import { emitV1Output, formatGithubAnnotations, formatV1FindingsText, parseOnlyDirs } from "./format";

function isExistingFile(pathArg: string): boolean {
  const abs = resolve(pathArg);
  return existsSync(abs) && statSync(abs).isFile();
}

function resolveBase(
  baseArg: string,
  headDir: string,
  opts: { readonly includeTests: boolean; readonly onlyDirs?: readonly string[]; readonly observations?: V1Observations },
): { readonly graph: GraphV1; readonly workspace: V2Workspace | null } {
  if (isExistingFile(baseArg)) return { graph: loadV1GraphFile(baseArg), workspace: null };
  const fromGit = loadBaseRevision(headDir, baseArg, opts);
  if (!fromGit) throw new Error(`Cannot resolve base graph file or git ref: ${baseArg}`);
  return fromGit;
}

export function runV1LintCommand(rest: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...rest],
    options: {
      cwd: { type: "string" },
      json: { type: "boolean", default: false },
      format: { type: "string", default: "text" },
      observations: { type: "string" },
      "pin-cache": { type: "string" },
      graph: { type: "string" },
      strict: { type: "boolean", default: false },
      only: { type: "string" },
      "include-tests": { type: "boolean", default: false },
      "github-annotations": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (values.help) {
    process.stdout.write(
      "Usage: pragma lint [dir] [--cwd <dir>] [--json|--format text|json] [--strict] [--observations <file>] [--pin-cache <file>] [--graph <file>] [--only <dirs>] [--include-tests] [--github-annotations]\n",
    );
    return 0;
  }
  const asJson = values.json || values.format === "json";
  if (!asJson && values.format !== "text") {
    process.stderr.write(`Unknown format: ${values.format} (expected text|json)\n`);
    return 2;
  }
  const dir = positionals[0] ?? values.cwd ?? process.cwd();
  const obs = loadV1Observations(values.observations, dir);
  const pinCache = loadV1PinCache(values["pin-cache"], dir);
  const ws = loadV1Workspace(dir, { includeTests: values["include-tests"], onlyDirs: parseOnlyDirs(values.only) });
  const assembled = assembleV1Graph(ws, { observations: obs });
  const graphResult = verifyV1(ws, assembled, { observations: obs, pinCache, strict: values.strict });
  const kernelWs = loadV2Workspace(dir, { includeTests: values["include-tests"] });
  // A narrowed walk would read a service's source in part, and its declarations would look stale.
  const sourceGraph = values.graph
    ? loadV1GraphFile(values.graph)
    : values.only
      ? assembleV1Graph(loadV1Workspace(dir, { includeTests: values["include-tests"] }), { observations: obs }).graph
      : assembled.graph;
  const kernel = lintKernel(kernelWs, {
    observations: obs, onlyDirs: parseOnlyDirs(values.only), astGrepHits: scanAstGrep(dir, kernelWs), graph: sourceGraph,
  });
  const source = waiveSourceFindings(kernelWs, unreportedByKernel(kernelWs, graphResult.findings));
  const unused = source.unused.filter(withinOnly(parseOnlyDirs(values.only)));
  const result = {
    findings: [...kernel.findings, ...unused, ...source.findings],
    errors: [...kernel.errors, ...source.findings.filter((f) => f.tier === "error")],
    warnings: [...kernel.warnings, ...unused, ...source.findings.filter((f) => f.tier === "warn")],
    pinStatuses: graphResult.pinStatuses,
  };

  if (asJson) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: result.errors.length === 0,
          errors: result.errors.length,
          warnings: result.warnings.length,
          findings: result.findings,
          ...(kernelWs.pragmaFiles.length > 0 ? { overrides: [...kernel.overrides, ...source.overrides], obligations: kernel.obligations } : {}),
          ...(result.pinStatuses.length > 0 ? { pin_statuses: result.pinStatuses } : {}),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    process.stdout.write(formatV1FindingsText(result.findings, result.pinStatuses));
    if (values["github-annotations"] || process.env.GITHUB_ACTIONS === "true") {
      process.stdout.write(formatGithubAnnotations(result.findings));
    }
  }
  return result.errors.length > 0 ? 1 : 0;
}

export function runV1GraphCommand(rest: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...rest],
    options: {
      cwd: { type: "string" },
      graph: { type: "string" },
      format: { type: "string", default: "json" },
      direction: { type: "string", default: "LR" },
      out: { type: "string" },
      observations: { type: "string" },
      "pin-cache": { type: "string" },
      strict: { type: "boolean", default: false },
      only: { type: "string" },
      "with-findings": { type: "boolean", default: false },
      "include-reads": { type: "boolean", default: false },
      "include-tests": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (values.help) {
    process.stdout.write(
      "Usage: pragma graph [dir] [--cwd <dir>] [--graph <file>] [--format json|mermaid|html] [--direction LR|TB] [--out <file>] [--with-findings] [--include-reads] [--only <dirs>] [--include-tests]\n",
    );
    return 0;
  }
  if (values.direction !== "LR" && values.direction !== "TB") {
    process.stderr.write(`Unknown direction: ${values.direction} (expected LR|TB)\n`);
    return 2;
  }

  let graph: GraphV1;
  let findings: readonly ReturnType<typeof verifyV1>["findings"][number][] = [];
  if (values.graph) {
    graph = loadV1GraphFile(values.graph);
  } else {
    const dir = positionals[0] ?? values.cwd ?? process.cwd();
    refuseYamlManifests(loadV2Workspace(dir, { includeTests: values["include-tests"] }));
    const obs = loadV1Observations(values.observations, dir);
    const pinCache = loadV1PinCache(values["pin-cache"], dir);
    const ws = loadV1Workspace(dir, { includeTests: values["include-tests"], onlyDirs: parseOnlyDirs(values.only) });
    const assembled = assembleV1Graph(ws, { observations: obs });
    const verified = verifyV1(ws, assembled, { observations: obs, pinCache, strict: values.strict });
    graph = assembled.graph;
    findings = waiveSourceFindings(loadV2Workspace(dir, { includeTests: values["include-tests"] }), verified.findings).findings;
  }

  let output: string;
  if (values.format === "json") {
    output = values["with-findings"]
      ? `${JSON.stringify({ ...JSON.parse(renderV1Json(graph)), findings }, null, 2)}\n`
      : renderV1Json(graph);
  } else if (values.format === "mermaid") {
    output = renderV1Mermaid(graph, findings, { direction: values.direction, includeReads: values["include-reads"] });
  } else if (values.format === "html") {
    output = renderV1Html(graph, findings);
  } else {
    process.stderr.write(`Unknown format: ${values.format} (expected json|mermaid|html)\n`);
    return 2;
  }
  emitV1Output(output, values.out);
  return 0;
}

export function runV1CheckOrDiffCommand(cmd: "check" | "diff", rest: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...rest],
    options: {
      cwd: { type: "string" },
      base: { type: "string" },
      json: { type: "boolean", default: false },
      format: { type: "string", default: cmd === "diff" ? "md" : "text" },
      out: { type: "string" },
      observations: { type: "string" },
      only: { type: "string" },
      "include-tests": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (values.help) {
    process.stdout.write(
      cmd === "check"
        ? "Usage: pragma check [<base-graph.json> <head-dir> | --base <ref|file> [--cwd <dir>]] [--json|--format text|json] [--observations <file>] [--only <dirs>] [--include-tests]\n"
        : "Usage: pragma diff [<base-graph.json> <head-dir> | --base <ref|file> [--cwd <dir>]] [--format md|text|json|mermaid|html] [--out <file>] [--observations <file>] [--only <dirs>] [--include-tests]\n",
    );
    return 0;
  }

  const baseArg = values.base ?? positionals[0];
  const headArg = values.base ? (positionals[0] ?? values.cwd ?? process.cwd()) : (positionals[1] ?? values.cwd);
  if (!baseArg || !headArg) {
    process.stderr.write(`Usage error: provide <base-graph.json> <head-dir> or --base <ref|file>\n`);
    return 2;
  }

  const onlyDirs = parseOnlyDirs(values.only);
  const headIsGraphFile = isExistingFile(headArg);
  const obs = headIsGraphFile ? undefined : loadV1Observations(values.observations, headArg);
  const headWs = headIsGraphFile
    ? null
    : loadV1Workspace(headArg, { includeTests: values["include-tests"], onlyDirs });
  const headGraph = headIsGraphFile
    ? loadV1GraphFile(headArg)
    : assembleV1Graph(headWs!, { observations: obs }).graph;
  const headKernel = headIsGraphFile ? null : loadV2Workspace(headArg, { includeTests: values["include-tests"] });
  if (cmd === "diff" && headKernel) refuseYamlManifests(headKernel);
  const base = resolveBase(baseArg, headIsGraphFile ? process.cwd() : headArg, {
    includeTests: values["include-tests"],
    onlyDirs,
    observations: obs,
  });
  const diff = diffV1Graphs(base.graph, headGraph, headWs?.parseFindings);

  if (cmd === "diff") {
    let out: string;
    if (values.format === "md") out = renderV1DiffMarkdown(diff);
    else if (values.format === "text") out = renderV1DiffText(diff);
    else if (values.format === "json" || values.json) out = renderV1DiffJson(diff);
    else if (values.format === "mermaid") out = renderV1DiffMermaid(diff, headGraph);
    else if (values.format === "html") out = renderV1DiffHtml(diff, headGraph);
    else {
      process.stderr.write(`Unknown diff format: ${values.format} (expected md|text|json|mermaid|html)\n`);
      return 2;
    }
    emitV1Output(out, values.out);
    return 0;
  }

  if (headKernel && headKernel.pragmaFiles.length > 0 && !base.workspace) {
    process.stderr.write("pragma: a saved graph holds no mandate scopes, so scope changes were not compared; use a git ref as --base\n");
  }
  const kernel = headKernel && checkKernel(headKernel, base.workspace, onlyDirs);
  const findings = [...(kernel?.findings ?? []), ...diff.findings];
  const blocking = findings.filter((f) => f.tier === "error");
  if (values.json || values.format === "json") {
    process.stdout.write(
      `${JSON.stringify({ status: blocking.length === 0 ? "pass" : "fail", ok: blocking.length === 0, findings, blocking: blocking.length, ...(headKernel?.pragmaFiles.length ? { obligations: kernel!.obligations } : {}) }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(formatV1FindingsText(findings));
  }
  return blocking.length > 0 ? 1 : 0;
}
