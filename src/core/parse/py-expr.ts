/**
 * Pure static Python expression reader, primitive call-config parser,
 * `[async] def` signature parser, and indentation-block scanner. Zero I/O.
 * Emits `StaticExpr` / `FnParamSig` so TS primitive helpers are reused verbatim.
 */

import type { StaticExpr, StaticObjMember } from "./expr-eval";
import type { FnParamSig } from "./fn-sig";
import type { PyTok } from "./py-lex";

const KW_KEY_ALIAS: Record<string, string> = { from_: "from", in_: "in", inputs: "in", outputs: "out" };
export const normalizePyKey = (key: string): string => KW_KEY_ALIAS[key] ?? key;

export class PyCursor {
  constructor(readonly toks: readonly PyTok[], public pos = 0) {}

  peek(offset = 0): PyTok | undefined { return this.toks[this.pos + offset]; }
  skipNewlines(): void { while (this.toks[this.pos]?.kind === "newline") this.pos++; }
  isPunct(val: string, offset = 0): boolean {
    const t = this.toks[this.pos + offset];
    return t?.kind === "punct" && t.value === val;
  }
  isIdent(val?: string, offset = 0): boolean {
    const t = this.toks[this.pos + offset];
    return t?.kind === "ident" && (val === undefined || t.value === val);
  }

  skipGroup(): void {
    const open = this.peek();
    if (!open || open.kind !== "punct") return;
    const close = open.value === "(" ? ")" : open.value === "[" ? "]" : open.value === "{" ? "}" : null;
    if (!close) return;
    let depth = 0;
    while (this.pos < this.toks.length) {
      const t = this.toks[this.pos++]!;
      if (t.kind !== "punct") continue;
      if (t.value === open.value) depth++;
      else if (t.value === close && --depth === 0) return;
    }
  }

  skipUntilTopLevel(stops: ReadonlySet<string>): void {
    let depth = 0;
    while (this.pos < this.toks.length) {
      const t = this.toks[this.pos]!;
      if (depth === 0 && ((t.kind === "punct" && stops.has(t.value)) || (t.kind === "newline" && stops.has("\n")))) return;
      if (t.kind === "punct") {
        if (t.value === "(" || t.value === "[" || t.value === "{") depth++;
        else if (t.value === ")" || t.value === "]" || t.value === "}") {
          if (depth === 0) return;
          depth--;
        }
      }
      this.pos++;
    }
  }
}

export function pyTokensToTypeText(toks: readonly PyTok[]): string {
  return toks
    .filter((t) => t.kind !== "newline")
    .map((t) => (t.kind === "string" ? JSON.stringify(t.value) : t.value))
    .join(" ")
    .replace(/\s*([[\]().,:|])\s*/g, "$1")
    .replace(/,\s*/g, ", ")
    .replace(/\|/g, " | ")
    .trim();
}

/** Find exclusive end token index of an indented Python suite (`def`/`class`) starting after `:`. */
export function computePyBlockEnd(toks: readonly PyTok[], colonIdx: number, headerIndent: number): number {
  let i = colonIdx + 1;
  if (i >= toks.length) return toks.length;
  if (toks[i]!.kind !== "newline") {
    while (i < toks.length && toks[i]!.kind !== "newline") i++;
    return i < toks.length ? i + 1 : toks.length;
  }
  while (i < toks.length) {
    while (i < toks.length && toks[i]!.kind === "newline") i++;
    if (i >= toks.length || toks[i]!.col <= headerIndent) return i;
    while (i < toks.length && toks[i]!.kind !== "newline") i++;
  }
  return toks.length;
}

const PY_VALUE_ENDS = new Set([",", ")", "]", "}", ":"]);
const PY_EXPR_STOPS = new Set([",", ")", "]", "}", ":", "\n"]);

export function readPyExpr(c: PyCursor): StaticExpr {
  c.skipNewlines();
  const t = c.peek();
  const line = t?.line ?? 1;
  if (!t) return { t: "opaque", line };

  let value: StaticExpr;
  if (t.kind === "string") {
    let v = t.value;
    let interpolated = Boolean(t.interpolated);
    c.pos++;
    while (c.peek()?.kind === "string") {
      if (c.peek()!.interpolated) interpolated = true;
      v += c.peek()!.value;
      c.pos++;
    }
    value = interpolated ? { t: "opaque", line } : { t: "str", v, line };
  } else if (t.kind === "punct" && t.value === "-" && c.peek(1)?.kind === "number") {
    c.pos += 2;
    const num = -Number(c.peek(-1)!.value.replace(/_/g, ""));
    value = Number.isFinite(num) ? { t: "num", v: num, line } : { t: "opaque", line };
  } else if (t.kind === "number") {
    c.pos++;
    const num = Number(t.value.replace(/_/g, ""));
    value = Number.isFinite(num) ? { t: "num", v: num, line } : { t: "opaque", line };
  } else if (t.kind === "ident" && (t.value === "True" || t.value === "False")) {
    c.pos++;
    value = { t: "bool", v: t.value === "True", line };
  } else if (t.kind === "ident" && t.value === "None") {
    c.pos++;
    value = { t: "null", line };
  } else if (t.kind === "punct" && (t.value === "[" || t.value === "(")) {
    const close = t.value === "[" ? "]" : ")";
    c.pos++;
    const items: StaticExpr[] = [];
    let sawComma = false;
    while (c.peek() !== undefined && !c.isPunct(close)) {
      if (c.isPunct(",")) { sawComma = true; c.pos++; continue; }
      if (c.isPunct("*")) {
        const at = c.peek()!.line;
        c.pos++;
        items.push({ t: "opaque", line: at, spread: readPyExpr(c) });
        continue;
      }
      items.push(readPyExpr(c));
      if (c.isPunct(",")) { sawComma = true; c.pos++; continue; }
      if (!c.isPunct(close)) c.skipUntilTopLevel(new Set([",", close]));
    }
    if (c.isPunct(close)) c.pos++;
    value = close === ")" && items.length === 1 && !sawComma ? items[0]! : { t: "arr", items, line };
  } else if (t.kind === "punct" && t.value === "{") {
    value = readPyDict(c);
  } else if (t.kind === "ident") {
    const parts = [t.value];
    c.pos++;
    while (c.isPunct(".") && c.isIdent(undefined, 1)) { parts.push(c.peek(1)!.value); c.pos += 2; }
    if (c.isPunct("(")) {
      const { posArgs } = readPyCallConfig(c);
      value = { t: "call", callee: parts.join("."), typeArgs: [], args: posArgs, line };
    } else {
      value = { t: "ident", name: parts.join("."), line };
    }
  } else {
    c.pos++;
    value = { t: "opaque", line };
  }

  const next = c.peek();
  if (next !== undefined && next.kind !== "newline" && !(next.kind === "punct" && PY_VALUE_ENDS.has(next.value))) {
    c.skipUntilTopLevel(PY_EXPR_STOPS);
    return { t: "opaque", line };
  }
  return value;
}

function readPyDict(c: PyCursor): StaticExpr {
  const line = c.peek()!.line;
  c.pos++;
  const members: StaticObjMember[] = [];
  while (c.peek() !== undefined && !c.isPunct("}")) {
    if (c.isPunct(",")) { c.pos++; continue; }
    if (c.isPunct("**")) {
      const l = c.peek()!.line;
      c.pos++;
      members.push({ key: null, shorthand: false, value: { t: "opaque", line: l, spread: readPyExpr(c) }, line: l });
    } else {
      const keyTok = c.peek()!;
      const keyExpr = readPyExpr(c);
      const key = keyExpr.t === "str" ? keyExpr.v : keyExpr.t === "ident" ? keyExpr.name : null;
      if (c.isPunct(":")) { c.pos++; members.push({ key, shorthand: false, value: readPyExpr(c), line: keyTok.line }); }
    }
    if (!c.isPunct(",") && !c.isPunct("}")) c.skipUntilTopLevel(new Set([",", "}"]));
  }
  if (c.isPunct("}")) c.pos++;
  return { t: "obj", members, line };
}

export interface PyCallArgs {
  readonly config: StaticExpr;
  readonly posArgs: readonly StaticExpr[];
}

/** Read Python call arguments `(...)`, merging any leading dict arg and keyword args into a `StaticExpr` object. */
export function readPyCallConfig(c: PyCursor): PyCallArgs {
  const line = c.peek()?.line ?? 1;
  if (!c.isPunct("(")) return { config: { t: "obj", members: [], line }, posArgs: [] };
  c.pos++;
  const posArgs: StaticExpr[] = [];
  const members: StaticObjMember[] = [];
  const seenKeys = new Set<string>();

  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",")) { c.pos++; continue; }
    if (c.isPunct("**")) {
      const l = c.peek()!.line;
      c.pos++;
      if (!c.isPunct("{")) { members.push({ key: null, shorthand: false, value: { t: "opaque", line: l, spread: readPyExpr(c) }, line: l }); continue; }
      const unpacked = readPyDict(c);
      if (unpacked.t === "obj") for (const m of unpacked.members) {
        const key = m.key ? normalizePyKey(m.key) : null;
        members.push({ ...m, key });
        if (key) seenKeys.add(key);
      }
      continue;
    }
    if (c.isPunct("*")) { c.skipUntilTopLevel(new Set([",", ")"])); continue; }
    if (c.peek()?.kind === "ident" && c.isPunct("=", 1)) {
      const kTok = c.peek()!;
      const normKey = normalizePyKey(kTok.value);
      c.pos += 2;
      members.push({ key: normKey, shorthand: false, value: readPyExpr(c), line: kTok.line });
      seenKeys.add(normKey);
    } else {
      posArgs.push(readPyExpr(c));
    }
    if (!c.isPunct(",") && !c.isPunct(")")) c.skipUntilTopLevel(new Set([",", ")"]));
  }
  if (c.isPunct(")")) c.pos++;

  const first = posArgs[0];
  if (first?.t === "obj") {
    members.unshift(...first.members.map((m) => ({ ...m, key: m.key ? normalizePyKey(m.key) : null })).filter((m) => m.key === null || !seenKeys.has(m.key)));
  } else if (first) {
    if (members.length === 0) return { config: first, posArgs };
    members.unshift({ key: null, shorthand: false, value: { t: "opaque", line: first.line, spread: first }, line: first.line });
  }
  return { config: { t: "obj", members, line }, posArgs };
}

export interface PyDefSignature {
  readonly name: string;
  readonly line: number;
  readonly defIndent: number;
  readonly params: readonly FnParamSig[];
  readonly returnType: string | null;
  readonly bodyStart: number;
  readonly bodyEnd: number;
}

/** Parse `[async] def <name>(params) [-> ret]:` starting at `async` or `def`. */
export function readPyDefSignature(toks: readonly PyTok[], startIdx: number, inClass: boolean): PyDefSignature | null {
  let i = startIdx;
  const defIndent = toks[startIdx]!.col;
  if (toks[i]?.kind === "ident" && toks[i]!.value === "async") i++;
  if (toks[i]?.kind !== "ident" || toks[i]!.value !== "def") return null;
  const nameTok = toks[i + 1];
  if (!nameTok || nameTok.kind !== "ident") return null;
  const c = new PyCursor(toks, i + 2);
  if (!c.isPunct("(")) return null;
  c.pos++;

  const params: FnParamSig[] = [];
  let rawParamIndex = 0;
  while (c.peek() !== undefined && !c.isPunct(")")) {
    if (c.isPunct(",") || c.isPunct("/")) { c.pos++; continue; }
    if (c.isPunct("*") && (c.isPunct(",", 1) || c.isPunct(")", 1))) { c.pos++; continue; }
    const startLine = c.peek()!.line;
    let starPrefix = "";
    if (c.isPunct("**")) { starPrefix = "**"; c.pos++; }
    else if (c.isPunct("*")) { starPrefix = "*"; c.pos++; }
    if (c.peek()?.kind !== "ident") { c.skipUntilTopLevel(new Set([",", ")"])); continue; }
    const pName = `${starPrefix}${c.peek()!.value}`;
    c.pos++;
    let typeText: string | null = null;
    if (c.isPunct(":")) {
      c.pos++;
      const tStart = c.pos;
      c.skipUntilTopLevel(new Set(["=", ",", ")"]));
      typeText = pyTokensToTypeText(toks.slice(tStart, c.pos)) || null;
    }
    if (c.isPunct("=")) { c.pos++; c.skipUntilTopLevel(new Set([",", ")"])); }
    const isSelfOrCls = inClass && rawParamIndex === 0 && (pName === "self" || pName === "cls");
    rawParamIndex++;
    if (!isSelfOrCls) params.push({ name: pName, typeText, line: startLine });
  }
  if (c.isPunct(")")) c.pos++;

  let returnType: string | null = null;
  if (c.isPunct("->")) {
    c.pos++;
    const rStart = c.pos;
    c.skipUntilTopLevel(new Set([":", "\n"]));
    returnType = pyTokensToTypeText(toks.slice(rStart, c.pos)) || null;
  }
  if (!c.isPunct(":")) return null;
  const colonIdx = c.pos;
  return { name: nameTok.value, line: nameTok.line, defIndent, params, returnType, bodyStart: colonIdx + 1, bodyEnd: computePyBlockEnd(toks, colonIdx, defIndent) };
}
