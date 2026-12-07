/**
 * Token-aware TypeScript/JavaScript comment stripper and relative
 * forbidden-import boundary checker. Pure (zero I/O).
 */

import { dirname, posix } from "node:path";
import type { ForbiddenImportRule } from "../../contracts/policy-schema";
import type { BoundaryFinding } from "./engine";

export interface SourceFile {
  /** Repo-root-relative path using POSIX `/` separators. */
  readonly path: string;
  readonly text: string;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "yield",
  "await",
  "of",
  "else",
  "do",
]);

const REGEX_PREFIX_PUNCT = new Set([
  "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "~", "^", "+", "-", "*", "%", "<", ">",
]);

/**
 * Strip `//` and `/* ... *\/` comments while keeping strings, template literals
 * (including nested `${...}` expressions), and `/.../` regex literals intact
 * without desyncing on division operators (`a / b`).
 */
export function stripTsComments(source: string): string {
  const out: string[] = [];
  const n = source.length;
  let i = 0;
  let lastToken = "";
  let regexAllowed = true;

  const isIdentStart = (c: string) => /[A-Za-z_$]/.test(c);
  const isIdentPart = (c: string) => /[A-Za-z0-9_$]/.test(c);

  const scanQuoted = (quote: string): void => {
    out.push(quote);
    i++;
    while (i < n) {
      const ch = source[i]!;
      out.push(ch);
      i++;
      if (ch === "\\" && i < n) {
        out.push(source[i]!);
        i++;
      } else if (ch === quote) break;
    }
    lastToken = "str";
    regexAllowed = false;
  };

  const scanRegex = (): void => {
    out.push("/");
    i++;
    let inClass = false;
    while (i < n) {
      const ch = source[i]!;
      out.push(ch);
      i++;
      if (ch === "\\" && i < n) {
        out.push(source[i]!);
        i++;
      } else if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) break;
      else if (ch === "\n") break;
    }
    while (i < n && /[A-Za-z]/.test(source[i]!)) {
      out.push(source[i]!);
      i++;
    }
    lastToken = "regex";
    regexAllowed = false;
  };

  const scanTemplate = (): void => {
    out.push("`");
    i++;
    while (i < n) {
      const ch = source[i]!;
      if (ch === "\\" && i + 1 < n) {
        out.push(ch, source[i + 1]!);
        i += 2;
      } else if (ch === "`") {
        out.push(ch);
        i++;
        break;
      } else if (ch === "$" && source[i + 1] === "{") {
        out.push("${");
        i += 2;
        scanBlock(true);
      } else {
        out.push(ch);
        i++;
      }
    }
    lastToken = "tpl";
    regexAllowed = false;
  };

  const scanBlock = (stopOnBrace: boolean): void => {
    let braceDepth = 0;
    while (i < n) {
      const ch = source[i]!;
      const next = source[i + 1];

      if (ch === "/" && next === "/") {
        i += 2;
        while (i < n && source[i] !== "\n") i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        i += 2;
        while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
          if (source[i] === "\n") out.push("\n");
          i++;
        }
        if (i < n) i += 2;
        out.push(" ");
        continue;
      }
      if (ch === '"' || ch === "'") {
        scanQuoted(ch);
        continue;
      }
      if (ch === "`") {
        scanTemplate();
        continue;
      }
      if (ch === "/" && regexAllowed) {
        scanRegex();
        continue;
      }
      if (stopOnBrace) {
        if (ch === "{") braceDepth++;
        else if (ch === "}") {
          out.push(ch);
          i++;
          if (braceDepth === 0) return;
          braceDepth--;
          lastToken = "}";
          regexAllowed = true;
          continue;
        }
      }
      if (isIdentStart(ch)) {
        const start = i;
        while (i < n && isIdentPart(source[i]!)) i++;
        const word = source.slice(start, i);
        out.push(word);
        lastToken = word;
        regexAllowed = REGEX_PREFIX_KEYWORDS.has(word);
        continue;
      }
      if (/[0-9]/.test(ch)) {
        const start = i;
        while (i < n && /[0-9a-fA-FxXoObB._eE]/.test(source[i]!)) i++;
        out.push(source.slice(start, i));
        lastToken = "num";
        regexAllowed = false;
        continue;
      }
      out.push(ch);
      i++;
      if (!/\s/.test(ch)) {
        lastToken = ch;
        regexAllowed = REGEX_PREFIX_PUNCT.has(ch);
      }
    }
  };

  scanBlock(false);
  void lastToken;
  return out.join("");
}

/**
 * Extract relative JS/TS module specifiers from real import/export/require
 * token positions (never matching text inside comments or string literals).
 */
export function extractRelativeImportSpecifiers(source: string): string[] {
  const clean = stripTsComments(source);
  const found: string[] = [];
  const n = clean.length;
  let i = 0;
  let prevWord = "";
  let expectParenSpec = false;
  let sawImportOrRequire = false;

  while (i < n) {
    const ch = clean[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      let val = "";
      let hasInterpolation = false;
      i++;
      while (i < n && clean[i] !== quote) {
        if (clean[i] === "\\" && i + 1 < n) {
          val += clean[++i]!;
        } else {
          if (quote === "`" && clean[i] === "$" && clean[i + 1] === "{") hasInterpolation = true;
          val += clean[i]!;
        }
        i++;
      }
      if (i < n) i++;
      if (!hasInterpolation && val.startsWith(".")) {
        if (prevWord === "from" || prevWord === "import" || expectParenSpec) {
          found.push(val);
        }
      }
      prevWord = "";
      expectParenSpec = false;
      sawImportOrRequire = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_$]/.test(clean[i]!)) i++;
      const word = clean.slice(start, i);
      prevWord = word;
      sawImportOrRequire = word === "import" || word === "require";
      expectParenSpec = false;
      continue;
    }
    if (ch === "(" && sawImportOrRequire) {
      expectParenSpec = true;
      prevWord = "";
      sawImportOrRequire = false;
      i++;
      continue;
    }
    prevWord = "";
    expectParenSpec = false;
    sawImportOrRequire = false;
    i++;
  }
  return found;
}

export function checkForbiddenImports(
  files: readonly SourceFile[],
  rules: readonly ForbiddenImportRule[],
): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];
  const compiled = rules.map((rule) => ({
    rule,
    dirPrefix: rule.sourceDir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""),
    patterns: rule.forbiddenTargets.map((p) => new RegExp(p)),
  }));

  for (const file of files) {
    const normPath = file.path.replace(/\\/g, "/").replace(/^\.\//, "");
    const matchingRules = compiled.filter(
      (c) => normPath === c.dirPrefix || normPath.startsWith(`${c.dirPrefix}/`),
    );
    if (matchingRules.length === 0) continue;

    const specs = extractRelativeImportSpecifiers(file.text);
    const fileDir = dirname(normPath);
    for (const spec of specs) {
      const resolved = posix.normalize(posix.join(fileDir, spec));
      for (const { rule, patterns } of matchingRules) {
        if (!patterns.some((re) => re.test(resolved))) continue;
        findings.push({
          rule: "forbidden-import",
          subject: `${normPath} -> ${resolved}`,
          message:
            rule.message ??
            `"${spec}" resolves to forbidden boundary target "${resolved}" (rule: ${rule.name ?? rule.sourceDir})`,
        });
      }
    }
  }
  return findings;
}
