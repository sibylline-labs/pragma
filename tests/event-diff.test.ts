import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { diffGraphs, formatDiffText, parseGraphFile, parseJsonFile, renderDiffMermaid } from "../src/core/graph/index";

const ROOT = resolve(import.meta.dir, "..");
const FIX = join(ROOT, "tests/fixtures/event-diff");
const read = (name: string) => readFileSync(join(FIX, name), "utf8");
const graph = (name: string) => parseGraphFile(parseJsonFile(read(name), name), name);

// The fixture: order.shipped is added and order.refunded removed; an emits and a consumes edge are added
// (emits carries its event), and an emits and a consumes edge are removed.
describe("event nodes and emits/consumes edges in the diff renders", () => {
  const left = graph("left.json");
  const right = graph("right.json");
  const body = diffGraphs(left, right);

  // admits: output-shape: a regression to one arrow for every edge type, a lost event shape or a lost event count
  // changes the string and nothing a type or lint rule reads.
  test("the Mermaid diff matches its golden", () => {
    expect(renderDiffMermaid(body, right)).toBe(read("diff.mmd"));
  });

  // admits: output-shape: the golden holds the properties; these name them so a reviewer reads what is pinned.
  test("an added emits is thick and green, a removed one dashed and red, and events keep the event shape", () => {
    const mmd = renderDiffMermaid(body, right);
    expect(mmd).toContain('==>|"+ emits · 1 event"|');
    expect(mmd).toContain('-.->|"- emits · 1 event"|');
    expect(mmd).toContain('-.->|"+ consumes"|');
    expect(mmd).toContain('-.->|"- consumes"|');
    expect(mmd).toContain('>"+ acme/order.shipped@1"]:::added');
    expect(mmd).toContain('>"- acme/order.refunded@1"]:::removed');
    expect(mmd).toContain('>"acme/order.paid@1"]:::unchanged');
  });

  // admits: output-shape: the text diff is what a terminal reader and the PR comment's findings read.
  test("the text diff matches its golden", () => {
    expect(formatDiffText(body)).toBe(read("diff.txt"));
  });

  // admits: boundary-io: the shipped CLI path (arg parsing, file reads, stdout) must produce the same bytes as the pure renderers.
  test("pragma diff <left> <right> prints the goldens for --format mermaid and text", () => {
    const run = (extra: string[]) =>
      spawnSync("bun", ["--no-env-file", "--config=/dev/null", join(ROOT, "bin/pragma.ts"), "diff", join(FIX, "left.json"), join(FIX, "right.json"), ...extra], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 30_000,
      });
    const mermaid = run(["--format", "mermaid"]);
    expect(mermaid.status).toBe(0);
    expect(mermaid.stdout).toBe(read("diff.mmd"));
    const text = run([]);
    expect(text.status).toBe(0);
    expect(text.stdout).toBe(read("diff.txt"));
  });

  // admits: boundary-io: the unchanged-pair path must not draw events or edges that did not change.
  test("two equal graphs draw the empty diagram", () => {
    expect(renderDiffMermaid(diffGraphs(left, left), left)).toBe('flowchart LR\n  empty["No architecture changes"]\n');
  });
});
