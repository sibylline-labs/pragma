/**
 * Bounded filesystem workspace discovery for pragma 1.0.0-alpha1.
 * Walks TS/TSX/MTS (and optional Python) sources, service names, package entrypoints,
 * tsconfig path aliases, and infra configs, delegating parsing to `src/core/parse/`.
 */

import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  parseV1Sources,
  type LanguageFileExtractor,
  type ParsedWorkspaceV1,
  type ServiceInfraFacts,
  type SourceFileInput,
} from "../core/parse/index";
import type { InfraProblem } from "../core/parse/infra";
import type { ParsedService } from "../core/v2/ir";
import { isTestRelPath, PRAGMA_FILE, SKIP_DIRS, toPosix } from "../core/v2/paths";
import { projectDeclaredServices } from "../core/v2/project";
import { readPragmaFile } from "../core/v2/read-file";
import { loadV1ServiceInfraFromDir } from "./infra";

const INFRA_NAMES = new Set(["cloudflare.config.ts", "wrangler.json", "wrangler.jsonc", "wrangler.toml"]);

interface DiscoveredService {
  readonly dirRel: string;
  readonly service: string;
}

function readPackageEntry(rootDir: string, dirAbs: string, pkgMap: Map<string, string>): string | null {
  const pkgFile = join(dirAbs, "package.json");
  if (!existsSync(pkgFile)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as {
      name?: string;
      main?: string;
      types?: string;
      exports?: unknown;
    };
    if (typeof pkg.name !== "string" || !pkg.name.trim()) return null;
    const relDir = toPosix(relative(rootDir, dirAbs));
    const entryCandidates = [
      typeof pkg.main === "string" ? pkg.main : undefined,
      typeof pkg.types === "string" ? pkg.types : undefined,
      "src/index.ts",
      "index.ts",
    ].filter((x): x is string => Boolean(x));
    for (const c of entryCandidates) {
      const cleaned = c.replace(/^\.\//, "");
      if (existsSync(join(dirAbs, cleaned))) {
        pkgMap.set(pkg.name, toPosix(relDir ? `${relDir}/${cleaned}` : cleaned));
        break;
      }
    }
    if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
      for (const [sub, val] of Object.entries(pkg.exports as Record<string, unknown>)) {
        const target = typeof val === "string"
          ? val
          : val && typeof val === "object" && typeof (val as Record<string, unknown>).import === "string"
            ? ((val as Record<string, unknown>).import as string)
            : val && typeof val === "object" && typeof (val as Record<string, unknown>).default === "string"
              ? ((val as Record<string, unknown>).default as string)
              : undefined;
        if (!target) continue;
        const cleaned = target.replace(/^\.\//, "");
        const key = sub === "." ? pkg.name : `${pkg.name}/${sub.replace(/^\.\//, "")}`;
        pkgMap.set(key, toPosix(relDir ? `${relDir}/${cleaned}` : cleaned));
      }
    }
    return pkg.name.replace(/^@[^/]+\//, "");
  } catch {
    return null;
  }
}

function inferServiceForFile(relPath: string, services: readonly DiscoveredService[]): string {
  const norm = toPosix(relPath);
  let best: DiscoveredService | null = null;
  for (const s of services) {
    if (!s.dirRel) continue;
    if (norm === s.dirRel || norm.startsWith(`${s.dirRel}/`)) {
      if (!best || s.dirRel.length > best.dirRel.length) best = s;
    }
  }
  if (best) return best.service;
  const parts = norm.split("/");
  if ((parts[0] === "apps" || parts[0] === "services" || parts[0] === "packages") && parts[1]) {
    return parts[1]!;
  }
  const rootSvc = services.find((s) => s.dirRel === "");
  return rootSvc?.service ?? "root";
}

function readTsPathAliases(rootDir: string, dirAbs: string, out: { prefix: string; targetDir: string }[]): void {
  const tsFile = join(dirAbs, "tsconfig.json");
  if (!existsSync(tsFile)) return;
  try {
    const raw = readFileSync(tsFile, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    const parsed = JSON.parse(raw) as { compilerOptions?: { paths?: Record<string, unknown> } };
    const paths = parsed?.compilerOptions?.paths;
    if (!paths || typeof paths !== "object") return;
    const relDir = toPosix(relative(rootDir, dirAbs));
    for (const [k, v] of Object.entries(paths)) {
      if (!k.endsWith("/*") || !Array.isArray(v) || typeof v[0] !== "string") continue;
      const prefix = k.slice(0, -1);
      const target = v[0].replace(/^\.\//, "").replace(/\/\*$/, "");
      out.push({ prefix, targetDir: relDir ? `${relDir}/${target}` : target });
    }
  } catch {
    /* ignore non-JSON tsconfig */
  }
}

function readPyProjectService(dirAbs: string): string | null {
  const pyFile = join(dirAbs, "pyproject.toml");
  if (!existsSync(pyFile)) return null;
  try {
    const raw = readFileSync(pyFile, "utf8");
    const section = /\[project\]([\s\S]*?)(?:\n\[|$)/.exec(raw)?.[1];
    const nameMatch = section ? /^\s*name\s*=\s*["']([^"']+)["']/m.exec(section) : null;
    return nameMatch?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Lists a directory for the walk. A directory below the root may be removed by another
 * process between being listed in its parent and being read (build caches, scratch dirs),
 * so ENOENT/ENOTDIR there means "nothing to scan". The root itself must exist: a missing
 * root still throws.
 */
export function listDir(dir: string, isRoot: boolean): Dirent[] | null {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!isRoot && (code === "ENOENT" || code === "ENOTDIR")) return null;
    throw err;
  }
}

export interface LoadV1WorkspaceOptions {
  readonly includeTests?: boolean;
  readonly sourceName?: string;
  readonly onlyDirs?: readonly string[];
  readonly pyExtractor?: LanguageFileExtractor;
}

/** Walk a repository directory on disk and parse all TS/TSX/MTS (and Python) sources + infra configs. */
export function loadV1Workspace(rootDir: string, opts: LoadV1WorkspaceOptions = {}): ParsedWorkspaceV1 {
  const absRoot = resolve(rootDir);
  const services: DiscoveredService[] = [];
  const declaredServices: ParsedService[] = [];
  const infraByService = new Map<string, ServiceInfraFacts>();
  const infraConfigs: ServiceInfraFacts[] = [];
  const infraProblems: InfraProblem[] = [];
  const pkgEntrypoints = new Map<string, string>();
  const tsPathAliases: { prefix: string; targetDir: string }[] = [];
  const pySourceRootSet = new Set<string>();
  const rawFiles: { rel: string; abs: string; lang: "ts" | "py" }[] = [];
  const onlyPrefixes = opts.onlyDirs?.map((d) => toPosix(d).replace(/^\/+|\/+$/g, "")).filter(Boolean);
  const dirAllowed = (relDir: string): boolean => {
    if (!onlyPrefixes || onlyPrefixes.length === 0 || relDir === "") return true;
    return onlyPrefixes.some((p) => relDir === p || relDir.startsWith(`${p}/`) || p.startsWith(`${relDir}/`));
  };
  const fileAllowed = (rel: string): boolean => {
    if (!onlyPrefixes || onlyPrefixes.length === 0) return true;
    return onlyPrefixes.some((p) => rel === p || rel.startsWith(`${p}/`));
  };

  const readDirs = new Set<string>();
  // As in the kernel, a config under a test path is a harness, not a deployed Worker.
  const deployed = (file: string): boolean => opts.includeTests === true || !isTestRelPath(file);
  const readInfra = (dirRel: string, service: string): void => {
    readDirs.add(dirRel);
    const infra = loadV1ServiceInfraFromDir(absRoot, dirRel, service, (p) => {
      if (deployed(p.file)) infraProblems.push(p);
    });
    if (!infra) return;
    infraByService.set(service, infra);
    if (deployed(infra.configFile)) infraConfigs.push(infra);
  };

  const walk = (dir: string): void => {
    const relDir = toPosix(relative(absRoot, dir));
    if (!dirAllowed(relDir)) return;
    const entries = listDir(dir, dir === absRoot);
    if (!entries) return;
    const pkgShort = readPackageEntry(absRoot, dir, pkgEntrypoints);
    const pySvc = readPyProjectService(dir);
    readTsPathAliases(absRoot, dir, tsPathAliases);

    if (pySvc) {
      pySourceRootSet.add(relDir);
      if (existsSync(join(dir, "src"))) pySourceRootSet.add(relDir ? `${relDir}/src` : "src");
    }

    const hasPragmaFile = entries.some((e) => e.isFile() && e.name === PRAGMA_FILE);
    const pragmaRel = relDir ? `${relDir}/${PRAGMA_FILE}` : PRAGMA_FILE;
    const inPragmaFile = hasPragmaFile ? readPragmaFile(pragmaRel, readFileSync(join(dir, PRAGMA_FILE), "utf8")).services : [];
    const declared = inPragmaFile.find((s) => s.name.trim() !== "")?.name ?? null;
    if (fileAllowed(pragmaRel) && (opts.includeTests || !isTestRelPath(pragmaRel))) declaredServices.push(...inPragmaFile);
    const hasInfra = entries.some((e) => e.isFile() && INFRA_NAMES.has(e.name));

    if (declared) {
      services.push({ dirRel: relDir, service: declared });
      readInfra(relDir, declared);
    } else if (hasInfra && relDir !== "") {
      const inferred = pkgShort ?? pySvc ?? basename(dir);
      services.push({ dirRel: relDir, service: inferred });
      readInfra(relDir, inferred);
    } else if (pySvc && (relDir === "" || /^(?:apps|services|packages)\/[^/]+$/.test(relDir))) {
      services.push({ dirRel: relDir, service: pySvc });
    } else if (pkgShort && /^(?:apps|services|packages)\/[^/]+$/.test(relDir)) {
      services.push({ dirRel: relDir, service: pkgShort });
    }

    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
        walk(abs);
        continue;
      }
      if (!e.isFile()) continue;
      // `pragma.ts` is read by the kernel in src/core/v2/ and projected below, never scanned as source.
      if (INFRA_NAMES.has(e.name) || e.name === PRAGMA_FILE) continue;
      if (e.name.endsWith(".d.ts") && e.name !== "env.d.ts") continue;
      const rel = toPosix(relative(absRoot, abs));
      if (!fileAllowed(rel)) continue;
      if (!opts.includeTests && isTestRelPath(rel)) continue;
      if (/\.(?:ts|tsx|mts)$/.test(e.name)) rawFiles.push({ rel, abs, lang: "ts" });
      else if (e.name.endsWith(".py")) rawFiles.push({ rel, abs, lang: "py" });
    }
  };

  walk(absRoot);
  rawFiles.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const sources: SourceFileInput[] = rawFiles.map((f) => ({
    path: f.rel,
    service: inferServiceForFile(f.rel, services),
    lang: f.lang,
    source: readFileSync(f.abs, "utf8"),
  }));

  // A root Worker beside nested ones is deployed too. `--only` leaves it out unless it is all there is.
  if (!readDirs.has("") && (services.length === 0 || !onlyPrefixes?.length)) readInfra("", basename(absRoot));

  const parsed = parseV1Sources(sources, {
    source: opts.sourceName ?? basename(absRoot),
    infraByService,
    infraConfigs,
    infraProblems,
    typeIndexOptions: {
      packageEntrypoints: pkgEntrypoints,
      tsPathAliases,
      pySourceRoots: [...pySourceRootSet].sort(),
    },
    pyExtractor: opts.pyExtractor,
  });
  return projectDeclaredServices(parsed, declaredServices);
}
