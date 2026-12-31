/**
 * Pure TypeScript JSDoc and type-annotation AST helpers for pragma 1.0.0-alpha1.
 * Bounded O(n) scanning over source text. Never invokes `tsc` or executes code.
 */

import { parseSrn } from "../../contracts/index";
import { ownerSlug } from "./srn-expr";

export {
  extractModuleEdges,
  type FileImport,
  type FileReExport,
  type LocalExportAlias,
} from "./module-edges";

export interface JsDocBlock {
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** Extract all JSDoc block comments with 1-based start/end lines, skipping strings and line comments. */
export function extractJsDocs(source: string): JsDocBlock[] {
  const out: JsDocBlock[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;

  while (i < n) {
    const ch = source[i]!;
    if (ch === "\n") { line++; i++; continue; }
    if (ch === '"' || ch === "'") {
      i++;
      while (i < n && source[i] !== ch) {
        if (source[i] === "\\") i += 2;
        else if (source[i] === "\n") break;
        else i++;
      }
      i++;
      continue;
    }
    if (ch === "`") {
      i++;
      let depth = 0;
      while (i < n) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "\n") line++;
        if (depth === 0 && source[i] === "`") { i++; break; }
        if (source[i] === "$" && source[i + 1] === "{") { depth++; i += 2; continue; }
        if (depth > 0 && source[i] === "}") depth--;
        i++;
      }
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl < 0 ? n : nl;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const isJsDoc = source[i + 2] === "*" && source[i + 3] !== "/";
      const startLine = line;
      const end = source.indexOf("*/", i + 2);
      if (end < 0) break;
      const raw = source.slice(i, end + 2);
      for (let k = i; k < end + 2; k++) if (source.charCodeAt(k) === 10) line++;
      if (isJsDoc) out.push({ text: raw, startLine, endLine: line });
      i = end + 2;
      continue;
    }
    i++;
  }
  return out;
}

export interface ParsedObjTag {
  readonly srn: string;
  readonly stateKind?: "entry" | "minted";
  readonly owner?: string;
  readonly independent?: boolean;
  readonly terminal?: boolean;
}

const OBJ_TAG_RE = /@?pragma:obj\s+(srn:obj:[^\s*()]+)(?:\s*\(([^)]*)\))?/;
const WIRE_TAG_RE = /@?pragma:wire\s+(srn:wire:[^\s*()]+)/;

export function parseObjTag(commentText: string): ParsedObjTag | null {
  const m = OBJ_TAG_RE.exec(commentText);
  if (!m) return null;
  const srn = m[1]!;
  const parsed = parseSrn(srn);
  if (!parsed || parsed.kind !== "obj") return null;
  const qualifiers = m[2]?.trim();
  if (!qualifiers) return { srn };

  let stateKind: "entry" | "minted" | undefined;
  let owner: string | undefined;
  let independent = false;
  let terminal = false;

  for (const part of qualifiers.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (part === "entry") stateKind = "entry";
    else if (part === "minted") { stateKind = "minted"; owner = parsed.owner; }
    else if (part.startsWith("minted:")) {
      stateKind = "minted";
      owner = ownerSlug(part.slice("minted:".length).trim()) || parsed.owner;
    } else if (part === "independent" || part === "independent: true") independent = true;
    else if (part === "terminal" || part === "terminal: true") terminal = true;
  }

  return {
    srn,
    ...(stateKind ? { stateKind } : {}),
    ...(owner ? { owner } : {}),
    ...(independent ? { independent } : {}),
    ...(terminal ? { terminal } : {}),
  };
}

export function parseWireTag(commentText: string): string | null {
  const m = WIRE_TAG_RE.exec(commentText);
  if (!m) return null;
  const srn = m[1]!;
  const parsed = parseSrn(srn);
  return parsed && parsed.kind === "wire" ? srn : null;
}

/** Split a top-level delimited string (by `,` or `|`) respecting `<...>`, `(...)`, `{...}`, `[...]`. */
export function splitTopLevel(expr: string, sep: "," | "|"): string[] {
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]!;
    if (c === "<" || c === "(" || c === "[" || c === "{") depth++;
    else if (c === ">" || c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    if (c === sep && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Parse outer generic `Name<Arg1, Arg2>` into `{ base, args }` or null. */
export function parseGenericType(raw: string): { readonly base: string; readonly args: readonly string[] } | null {
  const s = raw.trim();
  const lt = s.indexOf("<");
  if (lt <= 0 || !s.endsWith(">")) return null;
  const base = s.slice(0, lt).trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(base)) return null;
  let depth = 0;
  for (let i = lt; i < s.length; i++) {
    if (s[i] === "<") depth++;
    else if (s[i] === ">") {
      depth--;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return { base, args: splitTopLevel(s.slice(lt + 1, -1), ",") };
}

/** Parse outer Python bracket generic `Name[Arg1, Arg2]` with balanced `[...]`, or null. */
export function parseBracketGeneric(raw: string): { readonly base: string; readonly args: readonly string[] } | null {
  const s = raw.trim();
  const lb = s.indexOf("[");
  if (lb <= 0 || !s.endsWith("]")) return null;
  const base = s.slice(0, lb).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(base)) return null;
  let depth = 0;
  for (let i = lb; i < s.length; i++) {
    if (s[i] === "[") depth++;
    else if (s[i] === "]") {
      depth--;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return { base, args: splitTopLevel(s.slice(lb + 1, -1), ",") };
}

export const UNTYPED_BOUNDARY_NAMES = new Set([
  "any", "unknown", "Response", "Request", "object", "Object", "Function",
  "Any", "typing.Any", "dict", "Dict", "typing.Dict", "Mapping", "MutableMapping",
  "JSONResponse", "PlainTextResponse", "StreamingResponse", "HTMLResponse",
  "StarletteResponse", "httpx.Response", "requests.Response",
  "fastapi.Request", "fastapi.Response", "starlette.requests.Request", "starlette.responses.Response",
]);
export const VOID_LIKE_TYPES = new Set([
  "void", "undefined", "null", "never",
  "None", "NoReturn", "Never", "typing.NoReturn", "typing.Never",
]);
export const PRIMITIVE_SCALAR_TYPES = new Set([
  "string", "number", "boolean", "bigint", "symbol",
  "str", "int", "float", "bool", "bytes",
]);
