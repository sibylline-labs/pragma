/** Inserts one entry into a service's `doors` or `clients` object in `pragma.ts` text. Zero I/O. */

export type ServiceSection = "doors" | "clients";

/** Index just past the string or comment starting at `i`, or `i` when none starts there. */
function skipQuoted(src: string, i: number): number {
  const c = src[i]!;
  if (c === "/" && src[i + 1] === "/") {
    const nl = src.indexOf("\n", i);
    return nl < 0 ? src.length : nl;
  }
  if (c === "/" && src[i + 1] === "*") {
    const end = src.indexOf("*/", i + 2);
    return end < 0 ? src.length : end + 2;
  }
  if (c === '"' || c === "'" || c === "`") {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === "\\") j++;
      else if (src[j] === c) return j + 1;
    }
    return src.length;
  }
  return i;
}

/** Index of the `}` closing the `{` at `open`, or -1. */
function matchBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const skipped = skipQuoted(src, i);
    if (skipped !== i) {
      i = skipped - 1;
      continue;
    }
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

/** `{` index of the value of `key:` at depth one of the object opening at `open`, or -1. */
function topLevelObjectValue(src: string, open: number, close: number, key: string): number {
  let depth = 0;
  for (let i = open; i < close; i++) {
    const skipped = skipQuoted(src, i);
    if (skipped !== i) {
      i = skipped - 1;
      continue;
    }
    const c = src[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (depth === 1 && src.startsWith(key, i) && !/[\w$]/.test(src[i - 1] ?? " ")) {
      const m = /^\s*:\s*\{/.exec(src.slice(i + key.length));
      if (m) return i + key.length + m[0].length - 1;
    }
  }
  return -1;
}

/**
 * `source` with `entry` added as the first member of the service's `section`, creating the section
 * when absent. Null when the service's `defineService` options object cannot be located.
 */
export function insertServiceEntry(source: string, serviceName: string, section: ServiceSection, entry: string): string | null {
  const call = new RegExp(`defineService\\(\\s*["'\`]${serviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]\\s*,\\s*\\{`).exec(source);
  if (!call) return null;
  const open = call.index + call[0].length - 1;
  const close = matchBrace(source, open);
  if (close < 0) return null;
  const inner = topLevelObjectValue(source, open, close, section);
  if (inner >= 0) return `${source.slice(0, inner + 1)}\n${entry}${source.slice(inner + 1)}`;
  const body = source.slice(open + 1, close).trimEnd();
  const comma = body.trim() === "" || body.endsWith(",") ? "" : ",";
  const block = `${comma}\n  ${section}: {\n${entry}\n  },`;
  return `${source.slice(0, open + 1)}${body}${block}\n${source.slice(close)}`;
}
