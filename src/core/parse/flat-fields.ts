/**
 * Reads the `name: value` lines under a config-key marker in a comment block. Only
 * top-level scalars count; nested or multi-line values are skipped. Zero I/O.
 */

export type FlatValue = string | boolean;

function scalar(raw: string): FlatValue | null {
  const quoted = /^(["'])(.*)\1\s*(?:#.*)?$/.exec(raw);
  if (quoted) return quoted[2]!;
  const bare = raw.replace(/\s+#.*$/, "").trim();
  if (bare === "" || /^[>|&*!{["'#]/.test(bare)) return null;
  return bare === "true" ? true : bare === "false" ? false : bare;
}

export function readFlatFields(lines: readonly string[]): ReadonlyMap<string, FlatValue> {
  const out = new Map<string, FlatValue>();
  const indent = Math.min(...lines.filter((l) => l.trim() !== "").map((l) => l.search(/\S/)));
  for (const line of lines) {
    const m = /^(\s*)([A-Za-z_][\w-]*)\s*:(?:\s+(.*))?$/.exec(line);
    if (!m || m[1]!.length !== indent) continue;
    const value = scalar((m[3] ?? "").trim());
    if (value !== null) out.set(m[2]!, value);
  }
  return out;
}
