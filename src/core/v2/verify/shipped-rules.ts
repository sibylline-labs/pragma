/**
 * The shipped ast-grep rules, matched over the kernel's own tokens so a host with no
 * `ast-grep` binary can still run them. `rules/*.yml` stays the definition and `pragma lint` runs
 * it natively; a test compares the two, so change a rule and its matcher together.
 */

import type { LexTok } from "../../parse/lex";
import type { V2Workspace } from "../ir";
import { astGrepPlan, type AstGrepHit } from "./ast-grep";
import { Scopes } from "../scopes";
import { bareCastOf } from "./shipped-casts";
import { CorsFile } from "./shipped-cors";

interface ShippedRule {
  readonly id: string;
  readonly message: string;
  /** Whether the rule file has a second, `-tsx`, document for `.tsx` files. */
  readonly tsx?: boolean;
  /** Lines of the matches in one token stream, substitutions excluded. */
  readonly match: (toks: readonly LexTok[], tsx: boolean) => readonly number[];
}

const SECRET_NAME_RE = /^[a-z0-9_]*(?:secret|apiKey|api_key|webhookKey|signingKey|sharedSecret)$/i;
const EQUALITY = new Set(["===", "!==", "==", "!="]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
/** Operators that bind tighter than equality, so they stay inside one operand. */
const TIGHT = new Set(["+", "-", "*", "/", "%", "**", "<", ">", "<=", ">=", "~", "!", "++", "--", ".", "?.", "#"]);
const STATEMENT_WORDS = new Set(["return", "throw", "case", "yield", "else", "do", "default", "of"]);
const PREFIX_WORDS = new Set(["typeof", "void", "delete", "await", "new"]);

const isPunct = (t: LexTok | undefined, value: string): boolean => t?.kind === "punct" && t.value === value;
const isMember = (t: LexTok | undefined): boolean => isPunct(t, ".") || isPunct(t, "?.");

interface Operand {
  readonly secret: boolean;
  /** A lone quoted string, `null` or `undefined`: an emptiness check, not a secret compare. */
  readonly literal: boolean;
  readonly line: number;
}

/** One bracket level: the operand being read and the equality waiting for its right side. */
interface Frame {
  start: number;
  complete: boolean;
  left: Operand | null;
}

function secretCompares(toks: readonly LexTok[]): readonly number[] {
  const lines: number[] = [];
  const newFrame = (start: number): Frame => ({ start, complete: false, left: null });
  const stack: Frame[] = [newFrame(0)];

  const operand = (start: number, end: number): Operand | null => {
    const last = toks[end - 1];
    if (end <= start || !last) return null;
    const single = end - start === 1;
    return {
      secret: last.kind === "ident" && SECRET_NAME_RE.test(last.value) && (single || isMember(toks[end - 2])),
      literal: single && (last.kind === "string" || (last.kind === "ident" && (last.value === "null" || last.value === "undefined"))),
      line: toks[start]!.line,
    };
  };
  /** Ends the operand before `end` and judges the equality it completes. */
  const close = (f: Frame, end: number): Operand | null => {
    const right = operand(f.start, end);
    const { left } = f;
    f.left = null;
    if (!left || !right) return right;
    if ((left.secret || right.secret) && !left.literal && !right.literal) lines.push(left.line);
    return { secret: right.secret, literal: false, line: left.line };
  };
  const boundary = (f: Frame, end: number, next: number): void => {
    close(f, end);
    f.start = next;
    f.complete = false;
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    const f = stack[stack.length - 1]!;
    const sameLine = toks[i - 1]?.line === t.line;
    if (t.kind !== "punct") {
      const word = t.kind === "ident" && !isMember(toks[i - 1]) ? t.value : "";
      if (STATEMENT_WORDS.has(word)) boundary(f, i, i + 1);
      else if (f.complete && sameLine && (word === "as" || word === "satisfies")) boundary(f, i, i + 1);
      else if (f.complete && (word === "in" || word === "instanceof")) f.complete = false;
      else {
        // Two operands in a row start a new statement; a template after one is a tagged template.
        if (f.complete && t.kind !== "template") boundary(f, i, i);
        f.complete = !PREFIX_WORDS.has(word);
      }
    } else if (EQUALITY.has(t.value)) {
      f.left = close(f, i);
      f.start = i + 1;
      f.complete = false;
    } else if (OPENERS.has(t.value)) {
      if (t.value === "{" && f.complete) boundary(f, i, i);
      stack.push(newFrame(i + 1));
    } else if (CLOSERS.has(t.value)) {
      close(f, i);
      if (stack.length > 1) stack.pop();
      stack[stack.length - 1]!.complete = true;
    } else if (t.value === "!" && f.complete) {
      // ast-grep's grammar applies a trailing `!` to the whole comparison, unless `await` opens its right side.
      if (!sameLine) boundary(f, i, i);
      else if (f.left && toks[f.start]?.value !== "await") close(f, i);
    } else if ((t.value === "++" || t.value === "--") && f.complete) {
      continue;
    } else if (TIGHT.has(t.value)) {
      f.complete = false;
    } else {
      boundary(f, i, i + 1);
    }
  }
  for (const f of stack) close(f, toks.length);
  return lines;
}

/** Upper case only, so prose such as "Select a plan from ${x}" is not SQL. */
const SQL_CLAUSE_RE = /\b(?:ORDER|GROUP)\s+BY\s/;
const SQL_WRITE_RE = /\b(?:INSERT\s+INTO\s|DELETE\s+FROM\s|UPDATE\s+[A-Za-z0-9_`"${}]+\s+SET\s+[A-Za-z0-9_`"${}.]+\s*=)/i;

/** `SELECT … FROM`, from the first `SELECT` to the last `FROM` so a long text is read once. */
function isSelect(text: string): boolean {
  const select = /\bSELECT\s/.exec(text);
  if (!select) return false;
  for (let from = text.lastIndexOf("FROM"); from >= select.index + "SELECT".length + 2; from = text.lastIndexOf("FROM", from - 1)) {
    if (!/\w/.test(text[from - 1]!) && !/\w/.test(text[from + "FROM".length] ?? "")) return true;
  }
  return false;
}

/**
 * Tagged `sql` and `Prisma.sql` templates bind their substitutions as parameters, with or without
 * a single-name type argument as in sql<Row>`...`.
 */
function isBoundTemplate(toks: readonly LexTok[], i: number): boolean {
  const typed = isPunct(toks[i - 1], ">") && toks[i - 2]?.kind === "ident" && isPunct(toks[i - 3], "<");
  const tag = i - (typed ? 4 : 1);
  if (toks[tag]?.kind !== "ident" || toks[tag]!.value !== "sql") return false;
  if (!isMember(toks[tag - 1])) return true;
  return isPunct(toks[tag - 1], ".") && toks[tag - 2]?.kind === "ident" && toks[tag - 2]!.value === "Prisma" && !isMember(toks[tag - 3]);
}

function rawSqlTemplates(toks: readonly LexTok[]): readonly number[] {
  return toks.flatMap((t, i) => {
    if (t.kind !== "template" || !t.subs) return [];
    // The rule reads the literal with its backticks, which its table and column pattern accepts.
    const text = `\`${t.value}\``;
    const isSql = isSelect(text) || SQL_CLAUSE_RE.test(text) || SQL_WRITE_RE.test(text);
    return isSql && !isBoundTemplate(toks, i) ? [t.line] : [];
  });
}

const CUSTODY_CAST_TYPES = new Set(["any", "CustodyTagged"]);

/** Ends each import with a `;`, so a line after a semicolon-free one does not read as applied to its path. */
function endImports(toks: readonly LexTok[]): readonly LexTok[] {
  return toks.flatMap((t, i) => {
    const path = t.kind === "string" && toks[i - 1]?.kind === "ident" && ["from", "import"].includes(toks[i - 1]!.value);
    return path && !isPunct(toks[i + 1], ";") ? [t, { kind: "punct" as const, value: ";", line: t.line }] : [t];
  });
}

function custodyCasts(source: readonly LexTok[]): readonly number[] {
  const toks = endImports(source);
  const scopes = new Scopes(toks);
  return toks.flatMap((_, i) => {
    const start = bareCastOf(toks, scopes, i, CUSTODY_CAST_TYPES);
    return start === null ? [] : [toks[start]!.line];
  });
}

const RULES: Readonly<Record<string, ShippedRule>> = {
  "@sibylline-labs/pragma/rules/sec-empty-secret-compare.yml": {
    id: "sec-empty-secret-compare",
    message: "Compare secrets/API keys via a constant-time fail-closed helper (e.g. verifySharedSecret) instead of ==/===.",
    match: secretCompares,
  },
  "@sibylline-labs/pragma/rules/sec-raw-sql-interpolation.yml": {
    id: "sec-raw-sql-interpolation",
    message: "Do not interpolate dynamic expressions into SQL template strings; use parameterized queries and static identifier allowlists.",
    match: rawSqlTemplates,
  },
  "@sibylline-labs/pragma/rules/finance-no-custody-cast.yml": {
    id: "finance-no-custody-cast",
    message: "Do not cast to `any` or `CustodyTagged`; only a PciVaultWorker may reinterpret custody-tagged data.",
    match: custodyCasts,
  },
  "@sibylline-labs/pragma/rules/sec-no-wildcard-cors.yml": {
    id: "sec-no-wildcard-cors",
    message: "Answer a registered origin, never `*`: set Access-Control-Allow-Origin from a parameter typed `RegisteredOrigin`.",
    tsx: true,
    match: (toks) => new CorsFile(toks).wildcard(),
  },
  "@sibylline-labs/pragma/rules/sec-no-unvalidated-origin-reflect.yml": {
    id: "sec-no-unvalidated-origin-reflect",
    message: "Write Access-Control-Allow-Origin only from a parameter typed `RegisteredOrigin`, minted after a registry lookup. A raw `Origin` lets any site read the reply.",
    tsx: true,
    match: (toks, tsx) => new CorsFile(toks).reflect(tsx),
  },
};

/** The `astGrepRules` references `matchShippedRules` can run. */
export const IN_MEMORY_AST_GREP_RULES: readonly string[] = Object.keys(RULES);

/** The `files:` and `ignores:` of the rule files: `src/` of the service, tests and builds left out. */
const RULE_FILE_RE = /^src\/(?:.*\/)?[^/]+\.tsx?$/;
const IGNORED_RE = /(?:^|\/)(?:node_modules|dist|test|tests)\//;

function matchDeep(rule: ShippedRule, toks: readonly LexTok[], tsx: boolean): number[] {
  return [...rule.match(toks, tsx), ...toks.flatMap((t) => t.subs?.flatMap((s) => matchDeep(rule, s, tsx)) ?? [])];
}

/**
 * Runs the rules of `astGrepPlan` listed in `IN_MEMORY_AST_GREP_RULES`. Rules outside that list
 * are left to a host that has ast-grep. `// ast-grep-ignore` comments are not honoured here.
 */
export function matchShippedRules(ws: V2Workspace): readonly AstGrepHit[] {
  return astGrepPlan(ws).flatMap((scan) => {
    const rule = Object.hasOwn(RULES, scan.rule) ? RULES[scan.rule]! : null;
    if (!rule) return [];
    const prefix = scan.dir === "" ? "" : `${scan.dir}/`;
    return ws.sources.flatMap((s) => {
      const rel = s.path.slice(prefix.length);
      const tsx = rel.endsWith(".tsx");
      if (!s.path.startsWith(prefix) || !RULE_FILE_RE.test(rel) || IGNORED_RE.test(rel) || (tsx && !rule.tsx) || !s.toks) return [];
      const ruleId = tsx ? `${rule.id}-tsx` : rule.id;
      return matchDeep(rule, s.toks, tsx).map((line) => ({ rule: scan.rule, ruleId, file: s.path, line, message: rule.message }));
    });
  });
}
