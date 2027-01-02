/**
 * A bounded TypeScript lexer for the static event readers. It reads source as text and
 * never evaluates it: strings, template literals, comments and regex literals are
 * recognised only so their contents cannot be mistaken for code. Pure (zero I/O).
 *
 * Returns null when a string, template literal or block comment is still open at end
 * of file, or a bracket never closes, so a caller can fail closed instead of reading half
 * a module.
 *
 * JSX is read by element state: a tag's `/` is punctuation, and text between tags is skipped
 * so an apostrophe in it cannot open a string. When that reading leaves an element open
 * (the source was plain TypeScript with a generic arrow, say), it is read again without JSX.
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
  /** The tokens of each `${…}` substitution of a template literal, in order. */
  readonly subs?: readonly (readonly LexTok[])[];
}

/** Templates nested deeper than this are refused, so hostile input cannot exhaust the stack. */
const MAX_TEMPLATE_NESTING = 64;
const OPENER: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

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

/** How `<` is read: never as a tag, as one where nothing else fits, or as one wherever a cast could be. */
type JsxMode = "off" | "guess" | "tsx";

/** `path`, when given, tells a `.tsx` file, where `<T<U>>x` can only be a tag, from one where it is a cast. */
export function lexTs(source: string, path = ""): LexTok[] | null {
  return (lexFrom(source, 0, 1, 0, path.endsWith(".tsx") ? "tsx" : "guess") ?? lexFrom(source, 0, 1, 0, "off"))?.toks ?? null;
}

interface JsxFrame {
  /** `tag`: inside `<…>`; `kids`: between an opening and its closing tag. */
  phase: "tag" | "kids";
  /** Bracket depth the element sits at, so braces inside it are told apart from its own `>`. */
  readonly depth: number;
  closing: boolean;
  /** Open `<` of the tag's type arguments, whose `>` must not end the tag. */
  angles: number;
}

/** True when the type arguments opening at `at` are followed at once by `>`, as in `<Map<K, V>>value`. */
function isGenericCast(source: string, at: number): boolean {
  let angles = 0;
  for (let k = at; k < Math.min(source.length, at + 1000); k++) {
    if (source[k] === "<") angles++;
    else if (source[k] === ">" && source[k - 1] !== "=" && --angles === 0) return /^\s*>/.test(source.slice(k + 1, k + 200));
  }
  return true;
}

/** True when the `<` at `at` opens a JSX element rather than a comparison or a generic arrow. */
function opensJsxElement(source: string, at: number, jsx: JsxMode): boolean {
  const m = /^<(?:[A-Za-z_$][\w$.:-]*)?\s*/.exec(source.slice(at, at + 200));
  if (!m) return false;
  const rest = source.slice(at + m[0].length, at + 200);
  if (/^extends\b/.test(rest) && m[0].length > 1) return false;
  if (rest.startsWith("<")) return m[0].length > 1 && (jsx === "tsx" || !isGenericCast(source, at + m[0].length));
  if (rest.startsWith(">")) return !/^>\s*\(/.test(rest);
  return /^[/{A-Za-z_$]/.test(rest);
}

/** Statements whose `(...)` is a head and not an operand, so what follows its `)` starts an expression. */
const HEAD = /(?:^|[^.#] )(?:if|while|for|with|for await)$/;
/** True when a `(` after these tokens opens the head of a statement. */
const opensHead = (toks: readonly LexTok[]): boolean => HEAD.test(toks.slice(-3).map((t) => (t.kind === "ident" || t.kind === "punct" ? t.value : "0")).join(" "));

/** Every `//` comment by its line, so a marker inside a string is not taken for one. Null when the file cannot be read. */
export function lineCommentsOf(source: string, path = ""): ReadonlyMap<number, string> | null {
  const read = (jsx: JsxMode, out = new Map<number, string>()) => lexFrom(source, 0, 1, 0, jsx, out) && out;
  return read(path.endsWith(".tsx") ? "tsx" : "guess") ?? read("off");
}

/** Reads to the end of file or, inside a template substitution, to the `}` that closes it. */
function lexFrom(source: string, from: number, fromLine: number, nesting: number, jsx: JsxMode, comments?: Map<number, string>): { readonly toks: LexTok[]; readonly end: number } | null {
  if (nesting > MAX_TEMPLATE_NESTING) return null;
  const toks: LexTok[] = [];
  const n = source.length;
  let i = from;
  let line = fromLine;
  let regexAllowed = true;
  const open: string[] = [];
  const frames: JsxFrame[] = [];
  /** For each open `(`, whether it opened a statement head. */
  const heads: boolean[] = [];

  const advance = (to: number): void => {
    for (let k = i; k < to; k++) if (source.charCodeAt(k) === 10) line++;
    i = to;
  };

  while (i < n) {
    const ch = source[i]!;
    const top = frames[frames.length - 1];
    if (top?.phase === "kids" && open.length === top.depth && ch !== "{") {
      const next = source[i + 1];
      if (ch === "<" && next === "/") top.phase = "tag", top.closing = true;
      else if (ch === "<" && next !== undefined && /[A-Za-z_$>]/.test(next)) frames.push({ phase: "tag", depth: open.length, closing: false, angles: 0 });
      else {
        if (ch === "\n") line++;
        i++;
        continue;
      }
      toks.push({ kind: "punct", value: "<", line });
      i++;
      regexAllowed = false;
      continue;
    }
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
      comments?.set(line, source.slice(i, end < 0 ? n : end));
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
      let at = line;
      let val = "";
      const subs: LexTok[][] = [];
      while (k < n && source[k] !== "`") {
        const plain = subs.length === 0;
        if (source[k] === "\\" && k + 1 < n) {
          const dec = plain ? decodeJsEscape(source, k) : { ch: "", next: k + 2 };
          val += dec.ch;
          if (source[k + 1] === "\n") at++;
          k = dec.next;
          continue;
        }
        if (source[k] === "$" && source[k + 1] === "{") {
          const sub = lexFrom(source, k + 2, at, nesting + 1, jsx, comments);
          if (!sub) return null;
          subs.push(sub.toks);
          for (let j = k; j < sub.end; j++) if (source.charCodeAt(j) === 10) at++;
          k = sub.end + 1;
          continue;
        }
        if (source[k] === "\n") at++;
        if (plain) val += source[k]!;
        k++;
      }
      if (k >= n) return null;
      const raw = subs.length === 0 ? val : source.slice(i + 1, k);
      advance(k + 1);
      toks.push({ kind: "template", value: raw, line: startLine, ...(subs.length === 0 ? { plain: true } : { subs }) });
      regexAllowed = false;
      continue;
    }
    const inTag = top?.phase === "tag" && open.length === top.depth;
    if (ch === "/" && regexAllowed && !inTag) {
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
    if (ch === "}" && open.length === 0 && nesting > 0) return frames.length === 0 ? { toks, end: i } : null;
    if (jsx !== "off" && ch === "<" && regexAllowed && opensJsxElement(source, i, jsx)) {
      frames.push({ phase: "tag", depth: open.length, closing: false, angles: 0 });
      toks.push({ kind: "punct", value: "<", line: startLine });
      i++;
      regexAllowed = false;
      continue;
    }
    if (inTag && (ch === "<" || (ch === ">" && top.angles > 0))) {
      top.angles += ch === "<" ? 1 : -1;
      toks.push({ kind: "punct", value: ch, line: startLine });
      i++;
      regexAllowed = false;
      continue;
    }
    if (inTag && ch === ">") {
      const selfClosed = !top.closing && toks[toks.length - 1]?.value === "/";
      toks.push({ kind: "punct", value: ">", line: startLine });
      i++;
      if (top.closing || selfClosed) frames.pop();
      else top.phase = "kids";
      regexAllowed = false;
      continue;
    }
    const p3 = PUNCT3.find((p) => source.startsWith(p, i));
    const p2 = p3 === undefined ? PUNCT2.find((p) => source.startsWith(p, i)) : undefined;
    const p = p3 ?? p2 ?? ch;
    if (p === "(") heads.push(opensHead(toks));
    toks.push({ kind: "punct", value: p, line: startLine });
    if (p === "(" || p === "[" || p === "{") open.push(p);
    else if ((p === ")" || p === "]" || p === "}") && open.pop() !== OPENER[p]) return null;
    i += p.length;
    if (p === ")") regexAllowed = heads.pop() ?? false;
    // After an operand `!` is a postfix non-null assertion, and a `/` after it divides.
    else if (p !== "!") regexAllowed = REGEX_AFTER_PUNCT.has(p[p.length - 1]!) && p !== "++" && p !== "--";
  }
  return open.length === 0 && nesting === 0 && frames.length === 0 ? { toks, end: n } : null;
}

/** A string literal token's value: a quoted string, or a template literal with no substitution. */
export function literalOf(t: LexTok | undefined): string | null {
  if (t === undefined) return null;
  if (t.kind === "string") return t.value;
  if (t.kind === "template" && t.plain) return t.value;
  return null;
}
