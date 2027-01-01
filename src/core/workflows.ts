/**
 * Static checks over GitHub Actions workflows held in memory. They apply the rules of the
 * `security-surface` pack in `sibylline-labs/gates-action`, which is where a repository enforces
 * them; `pragma lint` does not run them. Zero I/O; a workflow that cannot be read is a finding.
 */

import { isMap, LineCounter, parseDocument } from "yaml";
import { compareCodepoints } from "../contracts/errors";
import { WORKFLOW_FIXES, type WorkflowFinding, type WorkflowFindingSlug } from "../contracts/workflows";
import { toPosix } from "./v2/paths";

const MAX_WORKFLOW_CHARS = 1_048_576;
const WORKFLOW_PATH_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
/** The inside of `${{ … }}`. A quoted string may hold `}}`. */
const EXPRESSION_RE = /\$\{\{((?:'[^']*'|[^'}]+|\}(?!\}))*)/g;
/** A string, or a name with its first `.key` or `['key']`. Groups: the dot of a property, the name, the key in each form. */
const REFERENCE_RE = /'[^']*'|"[^"]*"|(\.\s*)?([A-Za-z_][\w-]*)(?:\s*(?:\.\s*([\w-]+)|\[\s*(?:'([^']*)'|"([^"]*)")\s*\]))?/g;
const DEPLOY_RE =
  /\b(?:deploy|release|publish|ship|wrangler|kubectl\s+apply|terraform\s+apply|docker\s+push|npm\s+publish|gh\s+release)\b/i;
const ANCESTRY_RE = /\bmerge-base\s+--is-ancestor\b/;

type Mapping = Readonly<Record<string, unknown>>;

interface Job {
  readonly id: string;
  readonly line: number;
  readonly hasEnvironment: boolean;
  readonly deploys: boolean;
  readonly readsSecrets: boolean;
}

interface Workflow {
  readonly on: unknown;
  readonly jobs: readonly Job[];
  /** Secrets named outside `jobs:`, such as a top-level `env`, reach every job. */
  readonly readsSecrets: boolean;
  readonly checksAncestry: boolean;
}

const isMapping = (v: unknown): v is Mapping => typeof v === "object" && v !== null && !Array.isArray(v);
const textOf = (v: unknown): string => JSON.stringify(v) ?? "";
const strings = (v: unknown): readonly string[] =>
  (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");
const triggers = (on: unknown): readonly string[] => (isMapping(on) ? Object.keys(on) : strings(on));

/** Whether an expression reads the `secrets` context other than for the job's own token. Names ignore case, as GitHub's do. */
function readsSecrets(text: string): boolean {
  for (const [, expression] of text.matchAll(EXPRESSION_RE)) {
    for (const [, property, name, dotted, single, double] of expression!.matchAll(REFERENCE_RE)) {
      if (property !== undefined || name?.toLowerCase() !== "secrets") continue;
      if ((dotted ?? single ?? double)?.toUpperCase() !== "GITHUB_TOKEN") return true;
    }
  }
  return false;
}

function anyReadsSecrets(value: unknown): boolean {
  let found = false;
  JSON.stringify(value, (key, leaf: unknown) => {
    found ||= readsSecrets(key) || (typeof leaf === "string" && readsSecrets(leaf));
    return leaf;
  });
  return found;
}

function readJob(id: string, job: unknown, line: number): Job {
  const body = isMapping(job) ? job : {};
  const env = isMapping(body.environment) ? body.environment.name : body.environment;
  return {
    id, line,
    hasEnvironment: typeof env === "string" && env !== "",
    deploys: DEPLOY_RE.test(textOf({ id, name: body.name, steps: body.steps, uses: body.uses, with: body.with })),
    readsSecrets: body.secrets === "inherit" || anyReadsSecrets(job),
  };
}

/** The workflow, or the reason it cannot be read. */
function readWorkflow(source: string): Workflow | string {
  if (source.length > MAX_WORKFLOW_CHARS) return `it is longer than ${MAX_WORKFLOW_CHARS} characters`;
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, { lineCounter });
  if (doc.errors.length > 0) return `YAML error ${doc.errors[0]!.code}`;
  let root: unknown;
  try {
    root = doc.toJS();
  } catch {
    return "a YAML alias does not resolve";
  }
  if (!isMapping(root)) return "its root is not a mapping";

  const lines = new Map<string, number>();
  const jobsNode = doc.get("jobs", true);
  for (const { key } of isMap<{ value?: unknown; range?: readonly number[] | null }>(jobsNode) ? jobsNode.items : []) {
    if (key.range) lines.set(String(key.value), lineCounter.linePos(key.range[0]!).line);
  }
  const { jobs, ...rest } = root;
  return {
    // A YAML 1.1 document reads the key `on` as `true`.
    on: root.on ?? root.true,
    jobs: Object.entries(isMapping(jobs) ? jobs : {}).map(([id, job]) => readJob(id, job, lines.get(id) ?? 1)),
    readsSecrets: anyReadsSecrets(rest),
    checksAncestry: ANCESTRY_RE.test(textOf(jobs)),
  };
}

const pushFilter = (on: unknown): Mapping => (isMapping(on) && isMapping(on.push) ? on.push : {});
const filtersTags = (f: Mapping): boolean => "tags" in f || "tags-ignore" in f;
const filtersBranches = (f: Mapping): boolean => "branches" in f || "branches-ignore" in f;

/** A push trigger with no branch filter also fires on tags. */
function runsOnTags(on: unknown): boolean {
  const filter = pushFilter(on);
  return triggers(on).includes("push") && (filtersTags(filter) || !filtersBranches(filter));
}

/** Can code that is not on `main` or `master` start the workflow? */
function runsOnAnyBranch(on: unknown): boolean {
  const names = triggers(on);
  if (names.includes("pull_request") || names.includes("pull_request_target")) return true;
  if (!names.includes("push")) return false;
  const filter = pushFilter(on);
  if ("branches" in filter) {
    const branches = strings(filter.branches);
    return branches.length === 0 || branches.some((b) => b !== "main" && b !== "master");
  }
  return "branches-ignore" in filter || !filtersTags(filter);
}

const named = (jobs: readonly Job[]): string => jobs.map((j) => `'${j.id}'`).join(", ");

function verifyWorkflow(file: string, source: string): readonly WorkflowFinding[] {
  const finding = (slug: WorkflowFindingSlug, line: number, message: string): WorkflowFinding =>
    ({ slug, file, line, message, fix: WORKFLOW_FIXES[slug] });
  const w = readWorkflow(source);
  if (typeof w === "string") return [finding("ci-workflow-unparseable", 1, `'${file}' was not checked: ${w}`)];

  const found: WorkflowFinding[] = [];
  const deploys = runsOnTags(w.on) ? w.jobs.filter((j) => j.deploys) : [];
  const ungated = deploys.filter((j) => !j.hasEnvironment);
  if (deploys.length > 0 && (ungated.length > 0 || !w.checksAncestry)) {
    const gaps = [
      ...(ungated.length > 0 ? [`no protected environment on ${named(ungated)}`] : []),
      ...(w.checksAncestry ? [] : ["no check that the tagged commit is on the main branch"]),
    ];
    found.push(finding("ci-unreviewed-tag-deploy", (ungated[0] ?? deploys[0]!).line, `a tag push deploys with ${gaps.join(" and ")}`));
  }
  const exposed = runsOnAnyBranch(w.on) ? w.jobs.filter((j) => !j.hasEnvironment && (j.readsSecrets || w.readsSecrets)) : [];
  if (exposed.length > 0) {
    found.push(finding("ci-unprotected-secret-workflow", exposed[0]!.line,
      `${named(exposed)} can read secrets from any branch or pull request, with no protected environment`));
  }
  return found;
}

/** Checks every `.github/workflows/*.{yml,yaml}` in the repository; other files are ignored. */
export function verifyVirtualWorkflows(files: Readonly<Record<string, string>>): readonly WorkflowFinding[] {
  return Object.keys(files)
    .map((raw) => ({ raw, path: toPosix(raw).replace(/^(?:\.?\/)+/, "") }))
    .filter(({ path }) => WORKFLOW_PATH_RE.test(path))
    .sort((a, b) => compareCodepoints(a.path, b.path))
    .flatMap(({ raw, path }) => verifyWorkflow(path, files[raw]!));
}
