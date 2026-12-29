/** Plain-text rendering of a lab report. */

import type { LabReport, LabState, ScenarioResult } from "./lab";

const WIDTH = 96;
const RULE = "-".repeat(WIDTH);

/** Wraps `text` after `label`, with later lines aligned under the text. */
function field(label: string, text: string, indent = 3, column = 12): string {
  const pad = " ".repeat(indent + column);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && pad.length + line.length + 1 + word.length > WIDTH) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  return [...lines, line].map((l, i) => (i === 0 ? " ".repeat(indent) + label.padEnd(column) : pad) + l.trimEnd()).join("\n");
}

const renderState = (label: string, state: LabState): string[] =>
  state.findings.length === 0
    ? [field(label, "GREEN  no findings")]
    : [
        field(label, `RED    ${state.findings.map((f) => f.rule).join(", ")}`),
        ...state.findings.flatMap((f) => [field("", `${f.file}:${f.line}  ${f.message}`), field("", `Fix: ${f.fix}`)]),
      ];

const renderScenario = (s: ScenarioResult, index: number): string => [
  `${index + 1}. ${s.team}: ${s.title}`,
  `   --scenario ${s.id}`,
  "",
  field("Reported", s.reported),
  field("Our model", s.model),
  "",
  ...renderState("Before", s.vulnerable),
  "",
  field("Change", s.change.file),
  ...s.change.lines.map((l) => `     ${l}`.trimEnd()),
  "",
  ...renderState("After", s.hardened),
  ...s.hardened.owed.map((o) => field("Still owed", `a replay test of ${o}`)),
  "",
  field("Ends here", s.ends),
  ...s.sources.map((source, i) => field(i === 0 ? "Sources" : "", `${source.label}  ${source.url}`)),
  ...(s.passed ? [] : ["", field("PROBLEM", `expected ${s.expect} alone before the fix, and nothing after it`)]),
].join("\n");

export function renderReport(report: LabReport, elapsedMs: number): string {
  const { summary } = report;
  return [
    "Pragma Compromise Lab",
    "",
    "Lightdash, PostHog, Yotpo, Drupal, 1Password and Redis published details of security incidents or",
    "fixes in late 2026. Thank you to all six teams: the rest of us can learn from what they shared.",
    "",
    "Each model below runs through Pragma's real checks twice, before and after the fix.",
    RULE,
    ...report.scenarios.flatMap((s, i) => [renderScenario(s, i), RULE]),
    "The Honest Ceiling: where static analysis ends",
    "",
    ...report.ceiling.flatMap((row) => [
      `   ${row.disclosure}`,
      field("Catches", row.catches, 5),
      field("Misses", row.misses, 5),
      field("Next layer", row.next, 5),
      "",
    ]),
    "Limits of this lab",
    ...report.limits.map((l) => field("-", l, 3, 2)),
    RULE,
    `${summary.red}/${summary.total} red before the fix, ${summary.green}/${summary.total} green after it`,
    `${summary.passed ? "PASS" : "FAIL"} in ${Math.max(1, Math.round(elapsedMs))} ms`,
  ].join("\n");
}
