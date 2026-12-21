/**
 * Main CLI router for `@sibylline-labs/pragma`.
 */

import pkg from "../../package.json";
import { PragmaCliError } from "../contracts/errors";
import { runCheckCommand } from "./commands/check";
import { runDiffCommand } from "./commands/diff";
import { runGraphCommand } from "./commands/graph";
import { runLintCommand } from "./commands/lint";
import { runPushCommand } from "./commands/push";
import { reportCliError } from "./output";
import { runPragmaV1Cli } from "./v1/main";

const USAGE = `pragma ${pkg.version} — code-derived architecture graphs, pragma linting, and boundary policies

Usage:
  pragma <command> [options]

Commands:
  lint      Scan and validate inline pragmas (@pragma:* / eris:*) and manifests
  graph     Assemble architecture graph (--format json|mermaid|html)
  check     Enforce boundary policy (--format text|json|linear-extension) over code and target deltas
  diff      Diff a target.delta.json or two GraphIngest JSON files (--format text|json|mermaid|html|linear-extension)
  push      Optionally push assembled GraphIngest JSON to an explicitly configured URL
  v1        Run the 1.0.0-alpha1 typed state-machine CLI (lint|graph|check|diff)

Options:
  -h, --help      Show help
  -v, --version   Show version
`;

export async function runCli(argv: readonly string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    process.stdout.write(`${pkg.version}\n`);
    return 0;
  }

  try {
    switch (cmd) {
      case "lint":
        return await runLintCommand(rest);
      case "graph":
        return await runGraphCommand(rest);
      case "check":
        return await runCheckCommand(rest);
      case "diff":
        return await runDiffCommand(rest);
      case "push":
        return await runPushCommand(rest);
      case "v1":
        return runPragmaV1Cli(rest);
      default:
        throw new PragmaCliError({
          slug: "cli-usage",
          what: `unknown command "${cmd}"`,
          fix: "run `pragma --help` to list available commands",
        });
    }
  } catch (err) {
    return reportCliError(err);
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
