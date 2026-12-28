/**
 * Bounded filesystem workspace discovery for pragma 1.0.0-alpha1.
 * Walks TS/TSX/MTS (and optional Python) sources, manifests, package entrypoints,
 * tsconfig path aliases, and infra configs, delegating parsing to `src/core/parse/`.
 */

import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  parseV1Sources,
  type LanguageFileExtractor,
  type ParsedWorkspaceV1,
  type ServiceInfraFacts,
  type SourceFileInput,
} from "../core/parse/index";
import { loadV1ServiceInfraFromDir } from "./infra";

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", ".next", ".turbo", ".venv",
  "venv", "__pycache__", ".pytest_cache", ".wrangler", "coverage", ".claude",
]);
const MANIFEST_NAMES = new Set(["pragma.yaml", "eris.yaml"]);
const INFRA_NAMES = new Set(["cloudflare.config.ts", "wrangler.json", "wrangler.jsonc", "wrangler.toml"]);

const toPosix = (p: string): string => p.replace(/\\/g, "/");

function isTestRelPath(relPath: string): boolean {
  const norm = toPosix(relPath);
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(norm) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(norm) ||
    /(?:^|\/)test_[^/]+\.py$/.test(norm) ||
    /_test\.py$/.test(norm)
  );
}

interface DiscoveredService {
  readonly dirRel: string;
  readonly service: string;
}

function readManifestService(absFile: string): { kind?: string; service?: string } | null {
  try {
    const raw = parseYaml(readFileSync(absFile, "utf8")) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return null;
    return {
      ...(typeof raw.kind === "string" ? { kind: raw.kind } : {}),
      ...(typeof raw.service === "string" ? { service: raw.service } : {}),
    };
  } catch {
    return null;
  }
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
function listDir(dir: string, isRoot: boolean): Dirent[] | null {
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
  const infraByService = new Map<string, ServiceInfraFacts>();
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

    let manifestSvc: string | undefined;
    let isRootManifest = false;
    let hasInfra = false;
    for (const e of entries) {
      if (e.isFile() && MANIFEST_NAMES.has(e.name)) {
        const info = readManifestService(join(dir, e.name));
        if (info?.kind === "root") isRootManifest = true;
        if (info?.service) manifestSvc = info.service;
      }
      if (e.isFile() && INFRA_NAMES.has(e.name)) hasInfra = true;
    }

    if (manifestSvc && !isRootManifest) {
      services.push({ dirRel: relDir, service: manifestSvc });
      const infra = loadV1ServiceInfraFromDir(absRoot, relDir, manifestSvc);
      if (infra) infraByService.set(manifestSvc, infra);
    } else if (hasInfra && relDir !== "") {
      const inferred = pkgShort ?? pySvc ?? basename(dir);
      services.push({ dirRel: relDir, service: inferred });
      const infra = loadV1ServiceInfraFromDir(absRoot, relDir, inferred);
      if (infra) infraByService.set(inferred, infra);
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
      if (INFRA_NAMES.has(e.name)) continue;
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

  if (services.length === 0) {
    const rootInfra = loadV1ServiceInfraFromDir(absRoot, "", basename(absRoot));
    if (rootInfra) infraByService.set(rootInfra.service, rootInfra);
  }

  return parseV1Sources(sources, {
    source: opts.sourceName ?? basename(absRoot),
    infraByService,
    typeIndexOptions: {
      packageEntrypoints: pkgEntrypoints,
      tsPathAliases,
      pySourceRoots: [...pySourceRootSet].sort(),
    },
    pyExtractor: opts.pyExtractor,
  });
}
