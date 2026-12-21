/**
 * Additional promoted diff output formats (`text`, `json`, `mermaid`, `html`)
 * for pragma 1.0.0-alpha1 matching the incumbent output-contract surface. Zero I/O.
 */

import { compareCodepoints } from "../../../contracts/errors";
import { displayNameOfSrn, SCHEMA_VERSION_V1, type GraphV1, type V1Edge } from "../../../contracts/v1/index";
import type { GraphV1Diff } from "../verify/posture";
import { escapeHtml, safeEmbedJson } from "./html";
import { V1_HTML_CSS } from "./html-assets";

function edgeTag(edge: V1Edge): string {
  return edge.type === "calls" ? edge.via : "reads";
}

export function renderV1DiffText(diff: GraphV1Diff): string {
  const lines: string[] = [
    `status  ${diff.status}`,
    `nodes   +${diff.nodes.added.length} -${diff.nodes.removed.length} ~${diff.nodes.changed.length}`,
    `edges   +${diff.edges.added.length} -${diff.edges.removed.length} ~${diff.edges.changed.length}`,
  ];
  for (const n of diff.nodes.added) lines.push(`  + ${n.id}`);
  for (const n of diff.nodes.removed) lines.push(`  - ${n.id}`);
  for (const c of diff.nodes.changed) lines.push(`  ~ ${c.id} (${c.fields.map((f) => f.field).join(", ")})`);
  for (const e of diff.edges.added) lines.push(`  + ${e.id} [${edgeTag(e)}]`);
  for (const e of diff.edges.removed) lines.push(`  - ${e.id} [${edgeTag(e)}]`);
  for (const c of diff.edges.changed) lines.push(`  ~ ${c.id} (${c.fields.map((f) => f.field).join(", ")})`);
  if (diff.findings.length > 0) {
    lines.push("posture:");
    for (const f of diff.findings) {
      lines.push(`  ${f.tier === "error" ? "!" : "?"} ${f.slug} ${f.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function renderV1DiffJson(diff: GraphV1Diff): string {
  return `${JSON.stringify(
    {
      kind: "pragma.v1.graph-diff",
      schema_version: SCHEMA_VERSION_V1,
      ...diff,
    },
    null,
    2,
  )}\n`;
}

function mmdId(srn: string): string {
  return srn.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "n_");
}

function escMmd(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

export function renderV1DiffMermaid(diff: GraphV1Diff, contextGraph?: GraphV1): string {
  const lines: string[] = [
    "flowchart LR",
    "  classDef added fill:#14532d,stroke:#22c55e,color:#dcfce7,stroke-width:2px",
    "  classDef removed fill:#7f1d1d,stroke:#ef4444,color:#fee2e2,stroke-dasharray:5 5",
    "  classDef changed fill:#78350f,stroke:#f59e0b,color:#fef3c7,stroke-width:2px",
    "  classDef unchanged fill:#1e293b,stroke:#64748b,color:#e2e8f0",
  ];

  const nodeStatus = new Map<string, "added" | "removed" | "changed" | "unchanged">();
  const nodeLabels = new Map<string, string>();
  for (const n of contextGraph?.nodes ?? []) nodeLabels.set(n.id, n.name);
  for (const n of diff.nodes.added) { nodeStatus.set(n.id, "added"); nodeLabels.set(n.id, n.name); }
  for (const n of diff.nodes.removed) { nodeStatus.set(n.id, "removed"); nodeLabels.set(n.id, n.name); }
  for (const c of diff.nodes.changed) { nodeStatus.set(c.id, "changed"); nodeLabels.set(c.id, c.after.name); }

  const touchEndpoint = (srn: string) => {
    if (!nodeStatus.has(srn)) nodeStatus.set(srn, "unchanged");
    if (!nodeLabels.has(srn)) nodeLabels.set(srn, displayNameOfSrn(srn));
  };
  for (const e of diff.edges.added) { touchEndpoint(e.from); touchEndpoint(e.to); }
  for (const e of diff.edges.removed) { touchEndpoint(e.from); touchEndpoint(e.to); }
  for (const c of diff.edges.changed) { touchEndpoint(c.after.from); touchEndpoint(c.after.to); }

  for (const id of [...nodeStatus.keys()].sort(compareCodepoints)) {
    const cls = nodeStatus.get(id)!;
    const lbl = nodeLabels.get(id) ?? displayNameOfSrn(id);
    lines.push(`  ${mmdId(id)}["${escMmd(lbl)}"]:::${cls}`);
  }

  let idx = 0;
  const styles: string[] = [];
  for (const e of diff.edges.added) {
    lines.push(`  ${mmdId(e.from)} -->|"+ ${e.type} (${escMmd(edgeTag(e))})"| ${mmdId(e.to)}`);
    styles.push(`  linkStyle ${idx++} stroke:#22c55e,stroke-width:2px`);
  }
  for (const e of diff.edges.removed) {
    lines.push(`  ${mmdId(e.from)} -.->|"- ${e.type} (${escMmd(edgeTag(e))})"| ${mmdId(e.to)}`);
    styles.push(`  linkStyle ${idx++} stroke:#ef4444,stroke-dasharray:5 5`);
  }
  for (const c of diff.edges.changed) {
    const e = c.after;
    lines.push(`  ${mmdId(e.from)} -->|"~ ${e.type} (${escMmd(c.fields.map((f) => f.field).join(", "))})"| ${mmdId(e.to)}`);
    styles.push(`  linkStyle ${idx++} stroke:#f59e0b,stroke-width:2px`);
  }
  lines.push(...styles);
  return `${lines.join("\n")}\n`;
}

export function renderV1DiffHtml(diff: GraphV1Diff, contextGraph?: GraphV1): string {
  const errors = diff.findings.filter((f) => f.tier === "error").length;
  const mermaid = renderV1DiffMermaid(diff, contextGraph);
  const payload = safeEmbedJson({ kind: "pragma.v1.graph-diff", schema_version: SCHEMA_VERSION_V1, diff, mermaid });
  const heading = escapeHtml(`Pragma v1 Diff — ${diff.baseSource} -> ${diff.headSource}`);
  const summaryRows = [
    `Nodes: +${diff.nodes.added.length} / -${diff.nodes.removed.length} / ~${diff.nodes.changed.length}`,
    `Edges: +${diff.edges.added.length} / -${diff.edges.removed.length} / ~${diff.edges.changed.length}`,
    `Doors: +${diff.doors.added.length} / -${diff.doors.removed.length} / ~${diff.doors.changed.length}`,
  ];
  const findingItems = diff.findings
    .map(
      (f) =>
        `<div class="finding ${escapeHtml(f.tier)}"><div class="finding-head"><span>${escapeHtml(f.slug)}</span><span>${escapeHtml(f.tier.toUpperCase())}</span></div><div class="finding-msg">${escapeHtml(f.message)}</div><div class="finding-fix">Fix: ${escapeHtml(f.fix)}</div></div>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${heading}</title>
<style>${V1_HTML_CSS}
pre.diff-block { margin: 14px; padding: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; overflow: auto; font-size: 12px; }
</style>
</head>
<body>
<header class="bar">
  <h1>${heading}</h1>
  <span class="pill">${escapeHtml(SCHEMA_VERSION_V1)}</span>
  <span class="pill ${errors > 0 ? "err" : "ok"}">${errors > 0 ? `${errors} blocking` : "PASS"}</span>
  ${summaryRows.map((r) => `<span class="pill">${escapeHtml(r)}</span>`).join("")}
</header>
<main class="main">
  <section class="stage" style="overflow:auto">
    <pre class="diff-block">${escapeHtml(renderV1DiffText(diff))}</pre>
    <pre class="diff-block">${escapeHtml(mermaid)}</pre>
  </section>
  <aside class="aside">
    <div class="panel">${findingItems || '<p class="pill ok">No posture findings.</p>'}</div>
  </aside>
</main>
<script id="pragma-v1-diff-data" type="application/json">${payload}</script>
</body>
</html>
`;
}
