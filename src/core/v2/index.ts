/** Static kernel for directory-level `pragma.ts` files. Zero I/O. */

export type { AllowComment, ParsedService, ParsedZone, PragmaFile, SourceUnit, V2Workspace } from "./ir";
export { astGrepPlan, type AstGrepHit, type AstGrepScan } from "./verify/ast-grep";
export { insertServiceEntry, type ServiceSection } from "./edit";
export { INSPECT_MAX_LINES, inspectTargets, inspectV2 } from "./inspect";
export { checkV2Change, verifyV2, waiveSourceFindings, type SourceWaiverResult, type VerifyV2Options, type VerifyV2Result } from "./verify/index";
export { projectDeclaredServices } from "./project";
export { parseV2Workspace, type ParseV2Options } from "./workspace";
