/**
 * A bounded TypeScript lexer for the static event readers. It reads source as text and
 * never evaluates it: strings, template literals, comments and regex literals are
 * recognised only so their contents cannot be mistaken for code. Pure (zero I/O).
 *
 * Returns null when a string, template literal or block comment is still open at end
 * of file, or a bracket never closes, so a caller can fail closed instead of reading half
 * a module.
 */

export type LexKind = "ident" | "string" | "template" | "number" | "punct" | "regex";

export interface LexTok {
  readonly kind: LexKind;
  /** Decoded value for a string; raw text otherwise. */
  readonly value: string;
  /** 1-based line the token starts on. */
  readonly line: number;
  /** A template literal with no `${…}` substitution reads as a plain string. */
  readonly plain?: boolean;
}

const REGEX_AFTER_WORD = new Set([
  "return", "throw", "case", "typeof", "void", "delete", "in", "instanceof", "yield", "await", "of", "else", "do",
]);
const REGEX_AFTER_PUNCT = new Set("(,=:[!&|?{};~^+-*%<>".split(""));
const PUNCT3 = ["...", "===", "!==", "**=", "<<=", ">>="];
const PUNCT2 = ["=>", "?.", "??", "&&", "||", "==", "!=", "<=", ">=", "++", "--", "+=", "-=", "*=", "/=", "::"];

const decodeJsEscape = (source: string, k: number): { readonly ch: string; readonly next: number } => {
  const esc = source[k + 1]!;
  if (esc === "x" && /^[0-9A-Fa-f]{2}/.test(source.slice(k + 2, k + 4))) {
    return { ch: String.fromCodePoint(parseInt(source.slice(k + 2, k + 4), 16)), next: k + 4 };
  }
  if (esc === "u" && source[k + 2] === "{") {
    const close = source.indexOf("}", k + 3);
    const hex = close > k + 3 ? source.slice(k + 3, close) : "";
    const cp = /^[0-9A-Fa-f]{1,6}$/.test(hex) ? parseInt(hex, 16) : -1;
    if (cp >= 0 && cp <= 0x10ffff) return { ch: String.fromCodePoint(cp), next: close + 1 };
  }
  if (esc === "u" && /^[0-9A-Fa-f]{4}/.test(source.slice(k + 2, k + 6))) {
    return { ch: String.fromCodePoint(parseInt(source.slice(k + 2, k + 6), 16)), next: k + 6 };
  }
  const ch = esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "r" ? "\r" : esc === "\n" ? "" : esc;
  return { ch, next: k + 2 };
};

export function lexTs(source: string): LexTok[] | null {
  const toks: LexTok[] = [];
  const n = source.length;
  let i = 0;
  let line = 1;
  let regexAllowed = true;
  let depth = 0;

  const advance = (to: number): void => {
    for (let k = i; k < to; k++) if (source.charCodeAt(k) === 10) line++;
    i = to;
  };

  while (i < n) {
    const ch = source[i]!;
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v" || ch === "﻿") {
      i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end < 0 ? n : end;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return null;
      advance(end + 2);
      continue;
    }
    const startLine = line;
    if (ch === '"' || ch === "'") {
      let val = "";
      let k = i + 1;
      while (k < n && source[k] !== ch) {
        if (source[k] === "\n") return null;
        if (source[k] === "\\" && k + 1 < n) {
          const dec = decodeJsEscape(source, k);
          val += dec.ch;
          k = dec.next;
          continue;
        }
        val += source[k]!;
        k++;
      }
      if (k >= n) return null;
      advance(k + 1);
      toks.push({ kind: "string", value: val, line: startLine });
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      let k = i + 1;
      let depth = 0;
      let plain = true;
      let val = "";
      while (k < n) {
        const c = source[k]!;
        if (c === "\\" && k + 1 < n) {
          if (plain) {
            const dec = decodeJsEscape(source, k);
            val += dec.ch;
            k = dec.next;
          } else {
            k += 2;
          }
          continue;
        }
        if (depth === 0 && c === "`") break;
        if (c === "$" && source[k + 1] === "{") {
          plain = false;
          depth++;
          k += 2;
          continue;
        }
        if (depth > 0 && c === "}") depth--;
        if (plain) val += c;
        k++;
      }
      if (k >= n) return null;
      const raw = plain ? val : source.slice(i + 1, k);
      advance(k + 1);
      toks.push({ kind: "template", value: raw, line: startLine, ...(plain ? { plain: true } : {}) });
      regexAllowed = false;
      continue;
    }
    if (ch === "/" && regexAllowed) {
      let k = i + 1;
      let inClass = false;
      while (k < n) {
        const c = source[k]!;
        if (c === "\n") break;
        k++;
        if (c === "\\") k++;
        else if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
      }
      while (k < n && /[A-Za-z]/.test(source[k]!)) k++;
      toks.push({ kind: "regex", value: source.slice(i, k), line: startLine });
      i = k;
      regexAllowed = false;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let k = i;
      while (k < n && /[0-9A-Za-z._]/.test(source[k]!)) k++;
      toks.push({ kind: "number", value: source.slice(i, k), line: startLine });
      i = k;
      regexAllowed = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let k = i;
      while (k < n && /[A-Za-z0-9_$]/.test(source[k]!)) k++;
      const word = source.slice(i, k);
      toks.push({ kind: "ident", value: word, line: startLine });
      i = k;
      regexAllowed = REGEX_AFTER_WORD.has(word);
      continue;
    }
    const p3 = PUNCT3.find((p) => source.startsWith(p, i));
    const p2 = p3 === undefined ? PUNCT2.find((p) => source.startsWith(p, i)) : undefined;
    const p = p3 ?? p2 ?? ch;
    toks.push({ kind: "punct", value: p, line: startLine });
    if (p === "(" || p === "[" || p === "{") depth++;
    else if (p === ")" || p === "]" || p === "}") depth--;
    i += p.length;
    regexAllowed = REGEX_AFTER_PUNCT.has(p[p.length - 1]!) && p !== "++" && p !== "--";
  }
  return depth === 0 ? toks : null;
}

/** A string literal token's value: a quoted string, or a template literal with no substitution. */
export function literalOf(t: LexTok | undefined): string | null {
  if (t === undefined) return null;
  if (t.kind === "string") return t.value;
  if (t.kind === "template" && t.plain) return t.value;
  return null;
}
