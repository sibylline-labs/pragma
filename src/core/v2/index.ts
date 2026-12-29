/** Static kernel for directory-level `pragma.ts` files. Zero I/O. */

export type { AllowComment, ParsedService, ParsedZone, PragmaFile, SourceUnit, V2Workspace } from "./ir";
export { checkV2Change, verifyV2, type VerifyV2Options, type VerifyV2Result } from "./verify/index";
export { parseV2Workspace, type ParseV2Options } from "./workspace";
