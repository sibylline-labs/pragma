/**
 * Pull-request Markdown diff renderer for pragma 1.0.0-alpha1 posture checks. Zero I/O.
 */

import { formatAnchorFormula, type ReportedFinding } from "../../contracts/index";
import type { GraphV1Diff } from "../verify/posture";

export const V1_DIFF_COMMENT_MARKER = "<!-- pragma-v1-architecture-diff -->";

function escCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function renderV1DiffMarkdown(
  diff: GraphV1Diff,
  extraFindings: readonly ReportedFinding[] = [],
  mermaidDiff?: string,
): string {
  const seen = new Set<string>();
  const combined: ReportedFinding[] = [];
  for (const f of [...extraFindings, ...diff.findings]) {
    const key = `${f.gate}\0${f.slug}\0${f.file}\0${f.line}\0${f.symbol}\0${f.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(f);
  }
  const errors = combined.filter((f) => f.tier === "error");
  const warnings = combined.filter((f) => f.tier === "warn");
  const status = errors.length === 0 ? "PASS" : "FAIL";

  const lines: string[] = [
    V1_DIFF_COMMENT_MARKER,
    `## Pragma v1 Posture Diff — ${status}`,
    "",
    "| Metric | Count |",
    "|---|---|",
    `| Blocking findings | ${errors.length === 0 ? "0 (clean)" : `${errors.length} error(s)`} |`,
    `| Advisory warnings | ${warnings.length} |`,
    `| Doors | +${diff.doors.added.length} / -${diff.doors.removed.length} / ~${diff.doors.changed.length} |`,
    `| Nodes | +${diff.nodes.added.length} / -${diff.nodes.removed.length} / ~${diff.nodes.changed.length} |`,
    `| Edges | +${diff.edges.added.length} / -${diff.edges.removed.length} / ~${diff.edges.changed.length} |`,
    `| Trust anchor changes | ${diff.trustChanges.length} |`,
  ];

  if (combined.length > 0) {
    lines.push("", "### Findings", "", "| Gate | Tier | Slug | Target | Message | Fix |", "|---|---|---|---|---|---|");
    for (const f of combined) {
      lines.push(
        `| ${escCell(f.gate)} | ${f.tier.toUpperCase()} | \`${f.slug}\` | \`${escCell(f.symbol)}\` | ${escCell(f.message)} | ${escCell(f.fix)} |`,
      );
    }
  }

  if (diff.doors.added.length + diff.doors.removed.length + diff.doors.changed.length > 0) {
    lines.push("", "### Door Changes", "");
    for (const d of diff.doors.added) lines.push(`- **+** \`${d.id}\` (exposure: \`${d.exposure ?? "unknown"}\`)`);
    for (const d of diff.doors.removed) lines.push(`- **-** \`${d.id}\``);
    for (const c of diff.doors.changed) {
      lines.push(`- **~** \`${c.id}\` (changed: ${c.fields.map((f) => f.field).join(", ")})`);
    }
  }

  if (diff.edges.added.length + diff.edges.removed.length + diff.edges.changed.length > 0) {
    lines.push("", "### Edge Changes", "");
    for (const e of diff.edges.added) lines.push(`- **+** \`${e.id}\` (${e.type === "calls" ? e.via : "reads"})`);
    for (const e of diff.edges.removed) lines.push(`- **-** \`${e.id}\``);
    for (const c of diff.edges.changed) {
      lines.push(`- **~** \`${c.id}\` (changed: ${c.fields.map((f) => f.field).join(", ")})`);
    }
  }

  if (diff.trustChanges.length > 0) {
    lines.push("", "### Trust Anchor Changes", "", "| Edge | Before | After |", "|---|---|---|");
    for (const tc of diff.trustChanges) {
      lines.push(
        `| \`${escCell(tc.edgeId)}\` | \`${escCell(formatAnchorFormula(tc.before))}\` | \`${escCell(formatAnchorFormula(tc.after))}\` |`,
      );
    }
  }

  if (mermaidDiff) {
    lines.push("", "```mermaid", mermaidDiff.trimEnd(), "```");
  }

  lines.push("");
  return lines.join("\n");
}

export const renderDiffMarkdown = renderV1DiffMarkdown;
