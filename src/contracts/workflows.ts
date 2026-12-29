/** Findings of the GitHub Actions workflow checks, with one fix line per slug. */

/** Keys map 1:1 to `docs/ERRORS.md` headings. */
export const WORKFLOW_FIXES = {
  "ci-unreviewed-tag-deploy": "add a protected `environment:` to each deploy job and check that the tagged commit is on the main branch before deploying",
  "ci-unprotected-secret-workflow": "add a protected `environment:` to each job that reads secrets, or trigger it only on pushes to the main branch",
  "ci-workflow-unparseable": "fix the YAML so the workflow can be read",
} as const satisfies Record<string, string>;

export type WorkflowFindingSlug = keyof typeof WORKFLOW_FIXES;
export const WORKFLOW_FINDING_SLUGS = Object.keys(WORKFLOW_FIXES) as readonly WorkflowFindingSlug[];

export interface WorkflowFinding {
  readonly slug: WorkflowFindingSlug;
  readonly file: string;
  /** The first job at fault, counted from 1. */
  readonly line: number;
  readonly message: string;
  readonly fix: string;
}
