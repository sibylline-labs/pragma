/**
 * Public `graph-schema 1.0.0-alpha1` contract surface (`@sibylline-labs/pragma/contracts`).
 */

export * from "./srn";
export * from "./schema";
export * from "./pin-cache";
export * from "./trust-anchors";
export * from "./validate";
export * from "./v2/index";

import type { V2Finding } from "./v2/findings";
import type { V1Finding } from "./schema";
/** What reporters print: a graph-gate finding or a `pragma.ts` kernel finding. */
export type ReportedFinding = V1Finding | V2Finding;
