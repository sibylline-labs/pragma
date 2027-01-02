/**
 * Pure in-memory workspace parser entrypoint for pragma 1.0.0-alpha1 (zero I/O).
 * On-disk workspace discovery lives in `src/io/workspace.ts`.
 */

import type { V1Finding } from "../../contracts/index";
import { mergeRawTransportInfra, resolveServiceInfra, type ServiceInfraFacts } from "./infra";
import type {
  ParsedClientDecl,
  ParsedDoorDecl,
  ParsedEnvelopeDecl,
  ParsedObjectDecl,
  ParsedReadDecl,
  ParsedTransitionDecl,
  ParsedWorkspaceV1,
} from "./ir";
import { extractTsPrimitives, type TsFileExtractResult } from "./primitives";
import { extractPyPrimitives } from "./python";
import { mergeRouterBindings, type ParsedRouterBinding } from "./router-bindings";
import { srnKindChecker } from "./srn-kinds";
import { WorkspaceTypeIndex, type SourceFileInput, type TypeIndexOptions } from "./type-index";

export { buildServiceInfraFacts, deriveClientVia, type ServiceInfraFacts } from "./infra";
export type {
  ParsedClientDecl,
  ParsedDoorDecl,
  ParsedDoorMint,
  ParsedEnvelopeDecl,
  ParsedObjectDecl,
  ParsedReadDecl,
  ParsedTransitionDecl,
  ParsedWorkspaceV1,
} from "./ir";
export { extractTsPrimitives, parseAnchorExpr, type TsFileExtractResult } from "./primitives";
export { extractPyPrimitives } from "./python";
export {
  WorkspaceTypeIndex,
  type BoundaryTypeResolution,
  type SourceFileInput,
  type TypeIndexEntry,
  type TypeIndexOptions,
  type TypeResolveResult,
} from "./type-index";

export type LanguageFileExtractor = (
  file: SourceFileInput,
  typeIndex: WorkspaceTypeIndex,
  infra: ServiceInfraFacts | undefined,
) => Partial<TsFileExtractResult>;

export interface ParseV1SourcesOptions {
  readonly source?: string;
  readonly infraByService?: ReadonlyMap<string, ServiceInfraFacts>;
  readonly infraConfigs?: readonly ServiceInfraFacts[];
  readonly infraProblems?: ParsedWorkspaceV1["infraProblems"];
  readonly typeIndexOptions?: TypeIndexOptions;
  /** Optional pluggable extractor for non-TS languages (such as Python). */
  readonly pyExtractor?: LanguageFileExtractor;
}

/** Pure in-memory workspace parser (zero filesystem I/O). */
export function parseV1Sources(
  files: readonly SourceFileInput[],
  opts: ParseV1SourcesOptions = {},
): ParsedWorkspaceV1 {
  const infraByService = opts.infraByService ?? new Map<string, ServiceInfraFacts>();
  const typeIndex = new WorkspaceTypeIndex(files, opts.typeIndexOptions);
  const serviceSet = new Set<string>();
  const objects: ParsedObjectDecl[] = [];
  const envelopes: ParsedEnvelopeDecl[] = [];
  const transitions: ParsedTransitionDecl[] = [];
  const doors: ParsedDoorDecl[] = [];
  const clients: ParsedClientDecl[] = [];
  const reads: ParsedReadDecl[] = [];
  const routers: ParsedRouterBinding[] = [];
  const parseFindings: V1Finding[] = [];

  for (const svc of infraByService.keys()) serviceSet.add(svc);

  const pyExtract = opts.pyExtractor ?? extractPyPrimitives;

  for (const file of files) {
    serviceSet.add(file.service);
    const fileInfra = mergeRawTransportInfra(
      resolveServiceInfra({ infraByService, infraConfigs: opts.infraConfigs }, file.service, file.path),
    );
    const extracted =
      file.lang === "py"
        ? pyExtract(file, typeIndex, fileInfra)
        : extractTsPrimitives(file, typeIndex, fileInfra);
    if (!extracted) continue;
    if (extracted.objects) objects.push(...extracted.objects);
    if (extracted.envelopes) envelopes.push(...extracted.envelopes);
    if (extracted.transitions) transitions.push(...extracted.transitions);
    if (extracted.doors) doors.push(...extracted.doors);
    if (extracted.clients) clients.push(...extracted.clients);
    if (extracted.reads) reads.push(...extracted.reads);
    if (extracted.routers) routers.push(...extracted.routers);
    if (extracted.findings) parseFindings.push(...extracted.findings);
  }

  const kinds = srnKindChecker(parseFindings);
  return {
    source: opts.source ?? "local",
    services: [...serviceSet].sort(),
    objects: objects.map(kinds.object),
    envelopes,
    transitions: transitions.flatMap(kinds.transition),
    doors: mergeRouterBindings(doors.map(kinds.door), routers, parseFindings),
    clients: clients.flatMap(kinds.client),
    reads,
    infraByService,
    infraConfigs: opts.infraConfigs,
    infraProblems: opts.infraProblems,
    typeIndex,
    parseFindings,
  };
}
