/**
 * Builds a kernel workspace from repository files held in memory. The disk walker and
 * the browser entry both go through here, so they cannot read a repository differently.
 */

import { PragmaCliError } from "../../contracts/errors";
import type { PropertyPackSpec } from "../../contracts/v2/descriptors";
import { SHIPPED_PACKS } from "../packs/index";
import { lexTs } from "../parse/lex";
import { lexPy } from "../parse/py-lex";
import { parseInfraConfigText, type TomlParser } from "../parse/wrangler-doc";
import type { AllowComment, InfraUnit, ParsedService, ParsedZone, PragmaFile, ReadProblem, SourceUnit, V2Workspace } from "./ir";
import { baseName, classifyRepoFile, dirName, INFRA_FILES, isWithin, toPosix, type RepoFileKind } from "./paths";
import { readAllows, readHydrators, readPragmaFile } from "./read-file";

export interface ParseV2Options {
  readonly includeTests?: boolean;
  /** Property packs by the symbol `defineEstate({ packs })` names them with. */
  readonly packs?: Readonly<Record<string, PropertyPackSpec>>;
  readonly parseToml?: TomlParser;
}

const byDepth = (a: { dir: string }, b: { dir: string }): number => a.dir.length - b.dir.length;

/** The deepest service whose directory holds `path`. */
function owningService(services: readonly ParsedService[], path: string): ParsedService | null {
  return services.filter((s) => isWithin(path, s.dir)).sort(byDepth).pop() ?? null;
}

function enclosingZones(zones: readonly ParsedZone[], path: string): readonly ParsedZone[] {
  return zones.filter((z) => isWithin(path, z.dir)).sort(byDepth);
}

export function parseV2Workspace(files: Readonly<Record<string, string>>, opts: ParseV2Options = {}): V2Workspace {
  const groups: Record<RepoFileKind, { path: string; source: string }[]> = { pragma: [], "yaml-manifest": [], infra: [], source: [], python: [] };
  for (const raw of Object.keys(files).sort()) {
    const path = toPosix(raw).replace(/^(?:\.?\/)+/, "");
    const kind = classifyRepoFile(path, opts.includeTests);
    if (kind) groups[kind].push({ path, source: files[raw]! });
  }

  const allows: AllowComment[] = [];
  const pragmaFiles: PragmaFile[] = groups.pragma.map(({ path, source }) => {
    allows.push(...readAllows(source, path));
    return readPragmaFile(path, source);
  });
  const services = pragmaFiles.flatMap((f) => f.services);
  const zones = pragmaFiles.flatMap((f) => f.zones);

  const infra: InfraUnit[] = [];
  const infraProblems: (ReadProblem & { service: string })[] = [];
  const configured = new Set<string>();
  const byName = (name: string) => groups.infra.filter((f) => baseName(f.path) === name);
  for (const { path, source } of pragmaFiles.length > 0 ? INFRA_FILES.flatMap(byName) : []) {
    const dir = dirName(path);
    if (configured.has(dir)) continue;
    configured.add(dir);
    const service = owningService(services, path);
    const caller = service?.name ?? (baseName(dir) || "root");
    allows.push(...readAllows(source, path));
    try {
      infra.push({ service, caller, config: parseInfraConfigText(caller, path, source, opts.parseToml) });
    } catch (err) {
      if (!(err instanceof PragmaCliError)) throw err;
      infraProblems.push({ file: path, line: 1, symbol: caller, what: err.message, service: caller });
    }
  }

  const sources: SourceUnit[] = [];
  // Python is read for override comments only. Under a pragma.ts, a file that cannot be read is reported.
  for (const { path, source } of pragmaFiles.length > 0 ? groups.python : []) {
    allows.push(...readAllows(source, path));
    if (lexPy(source) || !pragmaFiles.some((p) => isWithin(path, p.dir))) continue;
    sources.push({ path, toks: null, service: owningService(services, path), zones: enclosingZones(zones, path), hydrators: [] });
  }
  const sourceProblems: ReadProblem[] = [];
  // Ordinary sources matter only once a pragma.ts governs them.
  for (const { path, source } of pragmaFiles.length > 0 ? groups.source : []) {
    const toks = lexTs(source);
    const read = toks ? readHydrators(toks, path) : null;
    if (read) sourceProblems.push(...read.reader.problems);
    allows.push(...readAllows(source, path));
    sources.push({
      path, toks, service: owningService(services, path), zones: enclosingZones(zones, path), hydrators: read?.hydrators ?? [],
    });
  }

  return {
    yamlManifests: groups["yaml-manifest"].map((f) => f.path),
    pragmaFiles,
    problems: [...pragmaFiles.flatMap((f) => f.problems), ...sourceProblems],
    services, zones, sources, infra, infraProblems, allows,
    packs: { ...SHIPPED_PACKS, ...opts.packs },
  };
}
