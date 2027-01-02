/** File selection shared by the disk walker and in-memory repositories. */

export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git", "node_modules", "dist", "build", ".next", ".turbo", ".venv",
  "venv", "__pycache__", ".pytest_cache", ".wrangler", "coverage", ".claude",
]);

export const PRAGMA_FILE = "pragma.ts";
export const YAML_MANIFESTS: ReadonlySet<string> = new Set(["pragma.yaml", "eris.yaml", "pragma.boundaries.yaml"]);
/** In order of precedence within one directory. */
export const INFRA_FILES = ["cloudflare.config.ts", "wrangler.json", "wrangler.jsonc", "wrangler.toml"] as const;

const SOURCE_RE = /\.[cm]?[jt]sx?$/;

export const toPosix = (p: string): string => p.replace(/\\/g, "/");
export const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Is `path` (a file or directory) inside `dir`? The root directory is `""`. */
export const isWithin = (path: string, dir: string): boolean =>
  dir === "" || path === dir || path.startsWith(`${dir}/`);

/** The item with the deepest directory holding `path`; the last one wins a tie. */
export const deepestWithin = <T>(items: readonly T[], path: string, dirOf: (item: T) => string): T | null =>
  items.filter((i) => isWithin(path, dirOf(i))).sort((a, b) => dirOf(a).length - dirOf(b).length).pop() ?? null;

export function isTestRelPath(relPath: string): boolean {
  const norm = toPosix(relPath);
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(norm) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(norm) ||
    /(?:^|\/)test_[^/]+\.py$/.test(norm) ||
    /_test\.py$/.test(norm)
  );
}

export type RepoFileKind = "pragma" | "yaml-manifest" | "infra" | "source" | "python";

/** What the kernel reads a file as, or null when it does not read it. */
export function classifyRepoFile(path: string, includeTests = false): RepoFileKind | null {
  const parts = path.split("/");
  if (parts.slice(0, -1).some((d) => d.startsWith(".") || SKIP_DIRS.has(d))) return null;
  if (!includeTests && isTestRelPath(path)) return null;
  const name = parts[parts.length - 1]!;
  if (name === PRAGMA_FILE) return "pragma";
  if (YAML_MANIFESTS.has(name)) return "yaml-manifest";
  if ((INFRA_FILES as readonly string[]).includes(name)) return "infra";
  if (name.endsWith(".py")) return "python";
  return SOURCE_RE.test(name) && !/\.d\.[cm]?ts$/.test(name) ? "source" : null;
}
