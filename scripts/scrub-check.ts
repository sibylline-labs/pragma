/**
 * Public repository hygiene check: fails when tracked/untracked files, git
 * history, or pull-request metadata carry private org references, internal
 * hosts, secret-store paths, personal emails, tracker/register/plan labels,
 * foreign commit SHAs, or token-shaped literals.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const SELF = "scripts/scrub-check.ts";
const PATTERN_FILES = new Set([SELF]);
const CONTACT_FILES = new Set(["README.md", "CONTRIBUTING.md", "SECURITY.md"]);
const LICENCE_FILES = new Set(["LICENSE", "NOTICE", "packages/lab/LICENSE"]);
const PUBLIC_HOSTS = new Set(["api.sibylline.group", "dash.sibylline.group"]);
const CONTACT_ADDRESSES = new Set(["security@sibylline.group", "support@sibylline.group"]);
const SKIP = new Set(["bun.lock"]);
const EXAMPLE_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const STANDARD_PREFIXES = new Set(["ABC", "RFC", "UTF", "SHA", "ISO", "CVE", "CWE", "EIP", "ERC"]);
const HISTORICAL_COMMIT_RULE_EXEMPTIONS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // Public finance-pack requirement shorthands in an already-published merge commit body;
  // kept immutable so downstream commit pins do not break.
  ["75b60de0c1b32aabb0650367cdc1768692c0d06f", new Set(["register-label"])],
]);

/** Public commits in other projects that the docs and the lab cite. */
const CITED_PUBLIC_COMMITS = [
  "44b60151b095cd20d679dbb2dfa7c055c4519211", // PostHog/posthog
];

export type KnownShas = ReadonlySet<string>;

type Rule = {
  id: string;
  re: RegExp;
  allow?: (match: RegExpExecArray, path: string, line: string, known: KnownShas) => boolean;
};

const RULES: Rule[] = [
  {
    id: "private-org",
    re: /sibylline/gi,
    allow: (m, path, line) => {
      const rest = line.slice(m.index + m[0].length);
      if (/^-labs\b/i.test(rest)) return true;
      if (/^-labs\w/i.test(rest)) return path === "";
      if (/^\.group\b/i.test(rest)) {
        const host = /[\w.-]*$/.exec(line.slice(0, m.index))![0] + m[0] + ".group";
        return CONTACT_FILES.has(path) || PUBLIC_HOSTS.has(host.toLowerCase());
      }
      if (/^ labs\b/i.test(rest)) return LICENCE_FILES.has(path) || CONTACT_FILES.has(path);
      return false;
    },
  },
  { id: "tracker-workspace", re: /linear\.app\//gi },
  { id: "internal-host", re: /\.svc\.cluster\.local|workers\.dev|\.run\.app\b|\.cloudfunctions\.net|\.appspot\.com/gi },
  { id: "bucket-path", re: /\b(gs|s3):\/\//gi },
  {
    id: "secret-store-path",
    re: /projects\/[^/\s]+\/secrets|secretmanager\.googleapis|gcloud secrets|keyRings\/|cryptoKeys\/|vault:\/\/|secret\/data\//gi,
  },
  {
    id: "email",
    re: /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g,
    allow: (m, path) => {
      const [whole, domain] = m;
      if (whole.startsWith("git@")) return true;
      if (EXAMPLE_DOMAIN.test(domain!)) return true;
      return CONTACT_ADDRESSES.has(whole.toLowerCase()) && CONTACT_FILES.has(path);
    },
  },
  { id: "tracker-label", re: /\b([A-Z]{2,6})-\d+\b/g, allow: (m) => STANDARD_PREFIXES.has(m[1]!) },
  { id: "requirements-label", re: /\bPRD-[A-Z0-9]/g },
  { id: "register-label", re: /\b[DRFM]\d{1,2}[a-z]?\b|\bDecision [A-Z]\b|\bClaim \d+\b/g },
  { id: "review-round", re: /\bround-\d\b/gi },
  { id: "private-pr", re: /\bPR #\d+/g },
  { id: "private-plan", re: /\bplan\b[^.\n]{0,4}§|\bPhase[- ]\d\b|\bthe plan(?:'s)?\b|dispatch prompt|task handoff/gi },
  { id: "private-section", re: /§\s*\d+[a-z]\b|§\s?[A-Z][a-z]+/g },
  {
    id: "private-sha",
    re: /(?<![-0-9A-Za-z])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])(?:[0-9a-f]{40}|[0-9a-f]{7,12})(?![-0-9A-Za-z])/g,
    allow: (m, path, _line, known) => {
      const sha = m[0];
      if (sha.length === 40 && path.startsWith("tests/fixtures/")) return true;
      for (const k of known) if (k.startsWith(sha)) return true;
      return false;
    },
  },
  {
    id: "token-shaped",
    re: new RegExp(
      [
        String.raw`\bgh[pousr]_[A-Za-z0-9]{36,}`,
        String.raw`\bgithub_pat_[A-Za-z0-9_]{22,}`,
        String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
        String.raw`aws_secret_access_key\W{1,4}[A-Za-z0-9/+]{40}\b`,
        String.raw`\bxox[baprs]-[0-9A-Za-z-]{10,}`,
        String.raw`\b[sr]k_(?:live|test)_[0-9A-Za-z]{10,}`,
        String.raw`\bsk-[A-Za-z0-9_-]{20,}`,
        String.raw`\bAIza[0-9A-Za-z_-]{35}`,
        String.raw`\beyJ[A-Za-z0-9_-]{10,}`,
        String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
      ].join("|"),
      "g",
    ),
  },
];

export function denylistRule(terms: readonly string[]): Rule | undefined {
  const words = terms.map((t) => t.trim()).filter((t) => t !== "" && !t.startsWith("#"));
  if (words.length === 0) return undefined;
  const alternation = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return { id: "denylist", re: new RegExp(`(?<![A-Za-z0-9])(?:${alternation})(?![A-Za-z0-9])`, "gi") };
}

export type Hit = { where: string; rule: string; text: string };

export interface ScanOptions {
  where?: string;
  known?: KnownShas;
  extra?: readonly Rule[];
  extraOnly?: boolean;
}

export function scan(path: string, text: string, opts: ScanOptions = {}): Hit[] {
  const { where = path, known = new Set<string>(), extra = [], extraOnly = false } = opts;
  const rules = extraOnly ? extra : [...RULES, ...extra];
  const hits: Hit[] = [];
  text.split("\n").forEach((line, i) => {
    const at = `${where}:${i + 1}`;
    for (const rule of rules) {
      for (const m of line.matchAll(rule.re)) {
        if (!rule.allow?.(m as RegExpExecArray, path, line, known)) {
          hits.push({ where: at, rule: rule.id, text: line.trim() });
        }
      }
    }
  });
  return hits;
}

const BRANCH_TRACKER_KEY: Rule = {
  id: "tracker-label",
  re: /(?<=\/)([a-z]{2,6})-\d+(?=[-_/]|\s|$)/gi,
  allow: (m) => STANDARD_PREFIXES.has(m[1]!.toUpperCase()),
};

export function prMetadata(event: unknown): { where: string; text: string; extra?: Rule[] }[] | undefined {
  type Head = { ref?: unknown; label?: unknown; repo?: { full_name?: unknown } | null; user?: { login?: unknown } | null };
  const pr = (event as { pull_request?: { number?: number; title?: unknown; body?: unknown; head?: Head } } | null)?.pull_request;
  const head = pr?.head;
  if (!pr || !head || typeof head.ref !== "string" || head.ref.trim() === "") return undefined;
  const ownerOf = (v: unknown, sep?: string): string | null | false => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") return false;
    const owner = sep === undefined ? v : v.includes(sep) ? v.split(sep)[0]! : undefined;
    return owner === undefined || owner.trim() === "" ? false : owner;
  };
  const obj = (v: unknown) => v === undefined || v === null || (typeof v === "object" && !Array.isArray(v));
  if (!obj(head.repo) || !obj(head.user)) return undefined;
  const found = [ownerOf(head.repo?.full_name, "/"), ownerOf(head.user?.login), ownerOf(head.label, ":")];
  if (found.includes(false)) return undefined;
  const owner = found.find((o): o is string => o !== null);
  if (owner === undefined) return undefined;
  const { title, body } = pr;
  if ((title !== undefined && typeof title !== "string") || (body !== undefined && body !== null && typeof body !== "string")) return undefined;
  return [
    { where: "pull request merge subject", extra: [BRANCH_TRACKER_KEY], text: `Merge pull request #${pr.number} from ${owner}/${head.ref}` },
    { where: "pull request title", text: title ?? "" },
    { where: "pull request body", text: body ?? "" },
  ];
}

function git(...args: string[]): string {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function knownShas(): Set<string> {
  const known = new Set([...CITED_PUBLIC_COMMITS, ...git("rev-list", "HEAD").split("\n").filter(Boolean)]);
  const scanPins = (file: string) => {
    if (!existsSync(file)) return;
    for (const m of readFileSync(file, "utf8").matchAll(/\buses:\s*\S+@([0-9a-f]{40})\b/g)) known.add(m[1]!);
  };
  const dir = ".github/workflows";
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) scanPins(join(dir, f));
  }
  scanPins("action.yml");
  return known;
}

const isText = (buf: Buffer) => !buf.subarray(0, 8000).includes(0);

function scanTree(known: KnownShas, extra: readonly Rule[]): Hit[] {
  return git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((p) => p && !SKIP.has(p) && lstatSync(p, { throwIfNoEntry: false })?.isFile())
    .flatMap((p) => {
      const buf = readFileSync(p);
      return isText(buf) ? scan(p, buf.toString("utf8"), { known, extra, extraOnly: PATTERN_FILES.has(p) }) : [];
    });
}

function scanHistory(known: KnownShas, extra: readonly Rule[]): Hit[] {
  const hits: Hit[] = [];
  const seen = new Set<string>();
  for (const row of git("rev-list", "--objects", "HEAD").split("\n")) {
    const [sha, path] = row.split(" ");
    if (!sha || !path || seen.has(sha) || SKIP.has(path)) continue;
    seen.add(sha);
    if (git("cat-file", "-t", sha).trim() !== "blob") continue;
    const text = git("cat-file", "-p", sha);
    if (!text.includes("\0")) hits.push(...scan(path, text, { where: `${sha.slice(0, 10)}:${path}`, known, extra, extraOnly: PATTERN_FILES.has(path) }));
  }
  for (const commit of git("rev-list", "HEAD").split("\n").filter(Boolean)) {
    const exempt = HISTORICAL_COMMIT_RULE_EXEMPTIONS.get(commit);
    hits.push(
      ...scan("", git("log", "-1", "--format=%B", commit), { where: `commit ${commit.slice(0, 10)}`, known, extra }).filter(
        (h) => !exempt?.has(h.rule),
      ),
    );
  }
  return hits;
}

function main(): number {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: { history: { type: "boolean", default: false }, denylist: { type: "string" }, "pr-event": { type: "string" } },
    strict: true,
  });
  if (values.history && git("rev-parse", "--is-shallow-repository").trim() === "true") {
    console.error("scrub-check: shallow clone cannot scan history; checkout with fetch-depth: 0");
    return 2;
  }
  const extra: Rule[] = [];
  if (values.denylist !== undefined) {
    if (!existsSync(values.denylist)) {
      console.error(`scrub-check: no denylist at ${values.denylist}`);
      return 2;
    }
    const rule = denylistRule(readFileSync(values.denylist, "utf8").split("\n"));
    if (rule) extra.push(rule);
  }
  const onPullRequest = Bun.env.GITHUB_EVENT_NAME === "pull_request";
  const eventFile = values["pr-event"] ?? (onPullRequest ? Bun.env.GITHUB_EVENT_PATH : undefined);
  if (onPullRequest && !eventFile) {
    console.error("scrub-check: pull_request event active but GITHUB_EVENT_PATH is empty");
    return 2;
  }
  const known = knownShas();
  let prHits: Hit[] = [];
  if (eventFile !== undefined) {
    if (!existsSync(eventFile)) {
      console.error(`scrub-check: no event payload at ${eventFile}`);
      return 2;
    }
    let event: unknown;
    try {
      event = JSON.parse(readFileSync(eventFile, "utf8"));
    } catch (e) {
      console.error(`scrub-check: cannot read ${eventFile} as JSON: ${(e as Error).message}`);
      return 2;
    }
    const parts = prMetadata(event);
    if (!parts) {
      console.error(`scrub-check: ${eventFile} holds no usable pull_request payload`);
      return 2;
    }
    prHits = parts.flatMap((p) => scan("", p.text, { where: p.where, known, extra: [...extra, ...(p.extra ?? [])] }));
  }
  const hits = [...prHits, ...(values.history ? [...scanTree(known, extra), ...scanHistory(known, extra)] : scanTree(known, extra))];
  for (const h of hits) console.log(`${h.where}: [${h.rule}] ${h.text}`);
  console.error(hits.length ? `scrub-check: ${hits.length} hit(s)` : "scrub-check: clean");
  return hits.length ? 1 : 0;
}

if (import.meta.main) process.exit(main());
