/**
 * Regex-aware tokenizer for static TypeScript policy files.
 * Skips comments and `/.../` regex literals so quotes inside regexes never
 * corrupt string tokenization.
 */

import { PragmaCliError } from "../contracts/errors";
import { stripTsComments } from "../core/policy/imports";

export type TokKind = "ident" | "string" | "template" | "number" | "punct" | "regex" | "eof";

export interface Tok {
  readonly kind: TokKind;
  readonly value: string;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "throw", "case", "typeof", "void", "delete", "in", "instanceof", "yield", "await", "of", "else", "do",
]);

const REGEX_PREFIX_PUNCT = new Set([
  "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "~", "^", "+", "-", "*", "%", "<", ">",
]);

export function failPolicy(file: string, detail: string): never {
  throw new PragmaCliError({
    slug: "policy-invalid",
    what: `static TypeScript policy ${file}: ${detail}`,
    fix: "use static literals, top-level const bindings, spreads, and template strings only (no function calls or imported spreads)",
  });
}

export function tokenizeTs(source: string, file: string): Tok[] {
  const clean = stripTsComments(source);
  const toks: Tok[] = [];
  let i = 0;
  const n = clean.length;
  let regexAllowed = true;

  while (i < n) {
    const ch = clean[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let val = "";
      i++;
      while (i < n && clean[i] !== quote) {
        if (clean[i] === "\\" && i + 1 < n) {
          const esc = clean[++i]!;
          val += esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "r" ? "\r" : esc;
        } else {
          val += clean[i]!;
        }
        i++;
      }
      if (i >= n) failPolicy(file, "unterminated string literal");
      i++;
      toks.push({ kind: "string", value: val });
      regexAllowed = false;
      continue;
    }
    if (ch === "`") {
      let raw = "";
      i++;
      let exprDepth = 0;
      while (i < n) {
        const c = clean[i]!;
        if (c === "\\" && i + 1 < n) {
          raw += c + clean[i + 1]!;
          i += 2;
        } else if (exprDepth === 0 && c === "`") {
          break;
        } else if (c === "$" && clean[i + 1] === "{") {
          raw += "${";
          exprDepth++;
          i += 2;
        } else if (exprDepth > 0 && c === "}") {
          raw += "}";
          exprDepth--;
          i++;
        } else {
          raw += c;
          i++;
        }
      }
      if (i >= n) failPolicy(file, "unterminated template literal");
      i++;
      toks.push({ kind: "template", value: raw });
      regexAllowed = false;
      continue;
    }
    if (ch === "/" && regexAllowed) {
      const start = i++;
      let inClass = false;
      while (i < n) {
        const c = clean[i]!;
        i++;
        if (c === "\\" && i < n) i++;
        else if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        else if (c === "\n") break;
      }
      while (i < n && /[A-Za-z]/.test(clean[i]!)) i++;
      toks.push({ kind: "regex", value: clean.slice(start, i) });
      regexAllowed = false;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < n && /[0-9._]/.test(clean[i]!)) i++;
      toks.push({ kind: "number", value: clean.slice(start, i).replace(/_/g, "") });
      regexAllowed = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(clean[i]!)) i++;
      const word = clean.slice(start, i);
      toks.push({ kind: "ident", value: word });
      regexAllowed = REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }
    if (clean.startsWith("...", i)) {
      toks.push({ kind: "punct", value: "..." });
      i += 3;
      regexAllowed = true;
      continue;
    }
    toks.push({ kind: "punct", value: ch });
    i++;
    regexAllowed = REGEX_PREFIX_PUNCT.has(ch);
  }
  toks.push({ kind: "eof", value: "" });
  return toks;
}
