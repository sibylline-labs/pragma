/**
 * Output formatters for boundary check findings (text, GitHub Actions
 * annotations, and JSON). Pure (zero I/O).
 */

import type { BoundaryFinding } from "./engine";

export interface BoundarySourceResult {
  readonly source: string;
  readonly findings: readonly BoundaryFinding[];
}

export function formatBoundaryFinding(source: string, f: BoundaryFinding): string {
  return `${f.rule} ${f.subject} [${source}]: ${f.message}`;
}

export function formatGithubAnnotation(line: string): string {
  const escaped = line.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  return `::error::${escaped}`;
}

export function formatBoundaryReport(
  results: readonly BoundarySourceResult[],
  options: { readonly githubActions?: boolean } = {},
): { readonly lines: string[]; readonly total: number } {
  const lines: string[] = [];
  const all: string[] = [];
  for (const r of results) {
    for (const f of r.findings) {
      const formatted = formatBoundaryFinding(r.source, f);
      all.push(formatted);
      lines.push(formatted);
      if (options.githubActions) lines.push(formatGithubAnnotation(formatted));
    }
  }
  const sources = results.map((r) => r.source).join(", ");
  if (all.length > 0) {
    lines.push("", `pragma check: ${all.length} finding(s) in ${sources}.`);
  } else {
    lines.push(`pragma check: clean (${sources}).`);
  }
  return { lines, total: all.length };
}
