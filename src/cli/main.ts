/**
 * Main CLI router for `pragma` (1.0.0-alpha1 grammar). `pragma-v1` and a leading
 * `v1` argument are accepted aliases.
 */

import pkg from "../../package.json";
import { PragmaCliError } from "../contracts/errors";
import { SCHEMA_VERSION_V1 } from "../contracts/index";
import { AUTHORING_USAGE, runAuthoringCommand } from "./authoring";
import { runV1CheckOrDiffCommand, runV1GraphCommand, runV1LintCommand } from "./commands";
import { formatFailureBlock } from "./output";

const USAGE = `pragma ${SCHEMA_VERSION_V1} (pkg ${pkg.version}) — typed architecture graphs, pragma.ts rules and static gates

Usage:
  pragma lint [dir] [--cwd <dir>] [--json|--format text|json] [--strict] [--observations <file>] [--pin-cache <file>] [--only <dirs>] [--include-tests] [--github-annotations]
  pragma graph [dir] [--cwd <dir>] [--graph <file>] [--format json|mermaid|html] [--direction LR|TB] [--out <file>] [--with-findings] [--include-reads] [--only <dirs>] [--include-tests]
  pragma check [<base-graph.json> <head-dir> | --base <ref|file> [--cwd <dir>]] [--json|--format text|json] [--observations <file>] [--only <dirs>] [--include-tests]
  pragma diff [<base-graph.json> <head-dir> | --base <ref|file> [--cwd <dir>]] [--format md|text|json|mermaid|html] [--out <file>] [--observations <file>] [--only <dirs>] [--include-tests]

${AUTHORING_USAGE}
Options:
  -h, --help      Show help
  -v, --version   Show version
`;

export function runPragmaV1Cli(argv: readonly string[]): number {
  if (argv[0] === "v1") return runPragmaV1Cli(argv.slice(1));
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    process.stdout.write(`${SCHEMA_VERSION_V1}\n`);
    return 0;
  }

  try {
    if (cmd === "lint") return runV1LintCommand(rest);
    if (cmd === "graph") return runV1GraphCommand(rest);
    if (cmd === "check" || cmd === "diff") return runV1CheckOrDiffCommand(cmd, rest);
    const authored = runAuthoringCommand(cmd, rest);
    if (authored !== null) return authored;
    process.stderr.write(`Unknown command: ${cmd}\n${USAGE}`);
    return 2;
  } catch (err) {
    if (err instanceof PragmaCliError) process.stderr.write(formatFailureBlock(err.failure));
    else process.stderr.write(`pragma error: ${(err as Error).message}\n`);
    return 2;
  }
}
