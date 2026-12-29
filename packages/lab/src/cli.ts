/** `pragma-lab` argument handling. stdout carries the result, stderr carries usage errors. */

import { parseArgs } from "node:util";
import manifest from "../package.json";
import { runLab } from "./lab";
import { renderReport } from "./render";
import { SCENARIOS } from "./scenarios";

export interface LabCliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const USAGE = `Usage: pragma-lab [options]

Models the late-2026 security disclosures from six teams and runs Pragma's checks on each one,
before and after the fix. No account, network access or configuration needed.

Options:
  --scenario <id>  Run one scenario
  --json           Print the report as JSON, with no timings
  --help, -h       Show help
  --version, -V    Show version

Scenarios:
${SCENARIOS.map((s) => `  ${s.id}`).join("\n")}

Exit codes: 0 every scenario went from red to green, 1 one did not, 2 bad usage`;

function parse(argv: readonly string[]) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      scenario: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "V" },
    },
  });
  if (values.scenario !== undefined && !SCENARIOS.some((s) => s.id === values.scenario)) {
    throw new Error(`Unknown scenario '${values.scenario}'`);
  }
  return values;
}

export function runLabCli(argv: readonly string[], io: LabCliIo): number {
  let options: ReturnType<typeof parse>;
  try {
    options = parse(argv);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }
  if (options.help || options.version) {
    io.stdout(options.help ? USAGE : `pragma-lab ${manifest.version}`);
    return 0;
  }
  const started = performance.now();
  const report = runLab(options.scenario);
  io.stdout(options.json ? JSON.stringify(report, null, 2) : renderReport(report, performance.now() - started));
  return report.summary.passed ? 0 : 1;
}
