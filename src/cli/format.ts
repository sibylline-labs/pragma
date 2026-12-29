/**
 * Output formatting helpers for the pragma 1.0.0-alpha1 CLI.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ReportedFinding, V1EdgePinStatus } from "../contracts/index";

export function formatV1FindingsText(
  findings: readonly ReportedFinding[],
  pinStatuses: readonly V1EdgePinStatus[] = [],
): string {
  const lines: string[] = [];
  if (findings.length === 0) {
    lines.push("pragma: clean (0 findings)");
  } else {
    for (const f of findings) {
      lines.push(
        `[${f.tier.toUpperCase()}] [${f.gate}/${f.slug}] ${f.file}:${f.line} (${f.symbol})\n  ${f.message}\n  fix: ${f.fix}`,
      );
    }
    const errs = findings.filter((f) => f.tier === "error").length;
    const warns = findings.filter((f) => f.tier === "warn").length;
    lines.push("", `Summary: ${errs} error(s), ${warns} warning(s)`);
  }
  for (const ps of pinStatuses) {
    lines.push(`pin [${ps.status}] ${ps.edgeId}${ps.pin ? `@${ps.pin}` : ""}: ${ps.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

export function emitV1Output(content: string, outPath: string | undefined): void {
  if (outPath) {
    const abs = resolve(outPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
    process.stderr.write(`pragma: wrote ${outPath}\n`);
  } else {
    process.stdout.write(content);
  }
}

export function formatGithubAnnotations(findings: readonly ReportedFinding[]): string {
  return findings
    .map((f) => {
      const level = f.tier === "error" ? "error" : "warning";
      const esc = `${f.message} | fix: ${f.fix}`.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      return `::${level} file=${f.file},line=${f.line}::[${f.gate}/${f.slug}] ${esc}\n`;
    })
    .join("");
}

export function parseOnlyDirs(raw: string | undefined): readonly string[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}
