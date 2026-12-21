/**
 * Bounded pure-TypeScript Python lexer for pragma 1.0.0-alpha1 (zero I/O, zero mypy).
 * Tracks logical newlines, indentation columns, full-line and inline `#` comments,
 * triple/raw/byte/f-strings (tokenizing `{...}` expressions inside f-strings), and
 * fails closed (returns null) on unclosed strings or unbalanced brackets.
 */

export type PyTokKind = "ident" | "string" | "number" | "punct" | "newline";

export interface PyTok {
  readonly kind: PyTokKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
  readonly interpolated?: boolean;
}

export interface PyFStringExpr {
  readonly hostTokIdx: number;
  readonly toks: readonly PyTok[];
}

export interface PyLexResult {
  readonly toks: readonly PyTok[];
  /** 1-based line -> `# ...` for comment-only lines (outside strings). */
  readonly comments: ReadonlyMap<number, string>;
  /** 1-based line -> `# ...` for trailing comments on code lines. */
  readonly inlineComments: ReadonlyMap<number, string>;
  /** Tokenized `{expr}` interpolations extracted from f-strings. */
  readonly fStringExprs: readonly PyFStringExpr[];
}

const STRING_PREFIX_RE = /^(?:rf|fr|rb|br|r|f|b|u)$/i;
const PUNCT3 = ["...", "//=", "**=", "<<=", ">>="];
const PUNCT2 = ["->", ":=", "**", "//", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>"];
const MAX_FSTRING_DEPTH = 4;

function extractFStringSlices(body: string, baseLine: number): { readonly code: string; readonly line: number }[] {
  const out: { code: string; line: number }[] = [];
  let line = baseLine;
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === "\n") { line++; i++; continue; }
    if (c === "{" && body[i + 1] === "{") { i += 2; continue; }
    if (c === "}" && body[i + 1] === "}") { i += 2; continue; }
    if (c === "{") {
      const exprLine = line;
      i++;
      const start = i;
      let depth = 1;
      let quote: string | null = null;
      let exprEnd = -1;
      while (i < body.length && depth > 0) {
        const ch = body[i]!;
        if (ch === "\n") line++;
        if (quote) {
          if (ch === "\\") { i += 2; continue; }
          if (ch === quote) quote = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
        if (ch === "{" || ch === "(" || ch === "[") depth++;
        else if (ch === "}" || ch === ")" || ch === "]") {
          depth--;
          if (depth === 0) {
            if (exprEnd < 0) exprEnd = i;
            i++;
            break;
          }
        } else if (depth === 1 && exprEnd < 0 && (ch === ":" || (ch === "!" && /[rsa]/.test(body[i + 1] ?? "")))) {
          exprEnd = i;
        }
        i++;
      }
      if (depth === 0 && exprEnd > start) {
        const code = body.slice(start, exprEnd).replace(/=\s*$/, "").trim();
        if (code) out.push({ code, line: exprLine });
      }
      continue;
    }
    i++;
  }
  return out;
}

function scanPyString(
  source: string,
  quotePos: number,
  isRaw: boolean,
  startLine: number,
): { readonly value: string; readonly rawBody: string; readonly endPos: number; readonly endLine: number; readonly lastLineStart: number } | null {
  const n = source.length;
  const q = source[quotePos]!;
  const triple = source[quotePos + 1] === q && source[quotePos + 2] === q;
  const delim = triple ? q.repeat(3) : q;
  let k = quotePos + delim.length;
  const bodyStart = k;
  let val = "";
  let line = startLine;
  let lastLineStart = -1;

  while (k < n) {
    if (source.startsWith(delim, k)) {
      return { value: val, rawBody: source.slice(bodyStart, k), endPos: k + delim.length, endLine: line, lastLineStart };
    }
    const ch = source[k]!;
    if (ch === "\n") {
      if (!triple) return null;
      line++;
      lastLineStart = k + 1;
      val += "\n";
      k++;
      continue;
    }
    if (ch === "\\" && k + 1 < n) {
      const next = source[k + 1]!;
      if (next === "\n") {
        line++;
        lastLineStart = k + 2;
        if (isRaw) val += "\\\n";
        k += 2;
        continue;
      }
      if (isRaw) {
        val += `\\${next}`;
      } else if (next === "x" && /^[0-9A-Fa-f]{2}/.test(source.slice(k + 2, k + 4))) {
        val += String.fromCodePoint(parseInt(source.slice(k + 2, k + 4), 16));
        k += 4;
        continue;
      } else if (next === "u" && /^[0-9A-Fa-f]{4}/.test(source.slice(k + 2, k + 6))) {
        val += String.fromCodePoint(parseInt(source.slice(k + 2, k + 6), 16));
        k += 6;
        continue;
      } else if (next === "U" && /^[0-9A-Fa-f]{8}/.test(source.slice(k + 2, k + 10))) {
        const cp = parseInt(source.slice(k + 2, k + 10), 16);
        val += cp <= 0x10ffff ? String.fromCodePoint(cp) : next;
        k += 10;
        continue;
      } else {
        val += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      }
      k += 2;
      continue;
    }
    val += ch;
    k++;
  }
  return null;
}

function lexPyInternal(source: string, fDepth: number, lineOffset: number): PyLexResult | null {
  const toks: PyTok[] = [];
  const comments = new Map<number, string>();
  const inlineComments = new Map<number, string>();
  const fStringExprs: PyFStringExpr[] = [];

  const n = source.length;
  let i = 0;
  let line = 1 + lineOffset;
  let lineStart = 0;
  let lineHasCode = false;
  let depth = 0;

  while (i < n) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\uFEFF") {
      i++;
      continue;
    }
    if (ch === "\\") {
      if (source[i + 1] === "\n") { i += 2; line++; lineStart = i; continue; }
      if (source[i + 1] === "\r" && source[i + 2] === "\n") { i += 3; line++; lineStart = i; continue; }
      i++;
      continue;
    }
    if (ch === "\n") {
      if (depth === 0 && toks.length > 0 && toks[toks.length - 1]!.kind !== "newline") {
        toks.push({ kind: "newline", value: "\n", line, col: 0 });
      }
      line++;
      i++;
      lineStart = i;
      lineHasCode = false;
      continue;
    }
    if (ch === "#") {
      const nl = source.indexOf("\n", i);
      const end = nl < 0 ? n : nl;
      const text = source.slice(i, end).replace(/\r$/, "");
      if (lineHasCode) inlineComments.set(line, text);
      else comments.set(line, text);
      i = end;
      continue;
    }

    const col = i - lineStart;
    const startLine = line;

    // Optional string prefix (r, f, b, u, rf, fr, rb, br) followed by quote
    let strPrefix = "";
    let quotePos = -1;
    if (ch === '"' || ch === "'") {
      quotePos = i;
    } else if (/[rfbuRFBU]/.test(ch)) {
      const p2 = source.slice(i, i + 2);
      if (STRING_PREFIX_RE.test(p2) && (source[i + 2] === '"' || source[i + 2] === "'")) {
        strPrefix = p2.toLowerCase();
        quotePos = i + 2;
      } else if (STRING_PREFIX_RE.test(ch) && (source[i + 1] === '"' || source[i + 1] === "'")) {
        strPrefix = ch.toLowerCase();
        quotePos = i + 1;
      }
    }
    if (quotePos >= 0) {
      const scanned = scanPyString(source, quotePos, strPrefix.includes("r"), startLine);
      if (!scanned) return null;
      const tokIdx = toks.length;
      const fSlices = strPrefix.includes("f") && fDepth < MAX_FSTRING_DEPTH ? extractFStringSlices(scanned.rawBody, startLine) : [];
      toks.push({ kind: "string", value: scanned.value, line: startLine, col, ...(fSlices.length > 0 ? { interpolated: true } : {}) });
      lineHasCode = true;
      for (const slice of fSlices) {
        const inner = lexPyInternal(slice.code, fDepth + 1, slice.line - 1);
        if (inner && inner.toks.length > 0) fStringExprs.push({ hostTokIdx: tokIdx, toks: inner.toks });
      }
      line = scanned.endLine;
      if (scanned.lastLineStart >= 0) lineStart = scanned.lastLineStart;
      i = scanned.endPos;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[i + 1] ?? ""))) {
      let k = i;
      while (k < n && /[0-9A-Za-z._]/.test(source[k]!)) k++;
      toks.push({ kind: "number", value: source.slice(i, k), line: startLine, col });
      lineHasCode = true;
      i = k;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let k = i;
      while (k < n && /[A-Za-z0-9_]/.test(source[k]!)) k++;
      toks.push({ kind: "ident", value: source.slice(i, k), line: startLine, col });
      lineHasCode = true;
      i = k;
      continue;
    }

    const p3 = PUNCT3.find((p) => source.startsWith(p, i));
    const p2 = p3 === undefined ? PUNCT2.find((p) => source.startsWith(p, i)) : undefined;
    const p = p3 ?? p2 ?? ch;
    toks.push({ kind: "punct", value: p, line: startLine, col });
    lineHasCode = true;
    if (p === "(" || p === "[" || p === "{") depth++;
    else if (p === ")" || p === "]" || p === "}") {
      depth--;
      if (depth < 0) return null;
    }
    i += p.length;
  }

  return depth === 0 ? { toks, comments, inlineComments, fStringExprs } : null;
}

/** Tokenize Python source into bounded tokens, comment maps, and f-string expressions. Returns null on unclosed strings/brackets. */
export function lexPy(source: string): PyLexResult | null {
  return lexPyInternal(source, 0, 0);
}
