import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import type * as Browser from "../src/core/browser";
import { verifyVirtualRepo, verifyVirtualWorkflows } from "../src/core/browser";
import { matchShippedRules } from "../src/core/v2/verify/shipped-rules";
import { loadV2Workspace, scanAstGrep } from "../src/io/index";
import { archWith } from "./support/arch-estate";

const REPO_ROOT = resolve(import.meta.dir, "..");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function repo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pragma-browser-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const BAD_SECRET = "export const bad = (presented: string, env: Env) => presented === env.WEBHOOK_SECRET;";
const BAD_SQL = "export const q = (col: string) => db.all(`SELECT id FROM items ORDER BY ${col}`);";

/** Shapes the rule files' own cases leave out: operand ends, precedence, tags and nesting. */
const SHAPES = [
  "const a = x === await cfg.secret;", "const a = x === cfg?.apiKey ? 1 : 2;", 'const a = x === "v1=" + cfg.secret;',
  "const a = x === y + secret;", "const a = this.#secret === x;", "const a = !secret === x;", "const a = typeof secret === x;",
  "const a = undefined === secret;", 'const a = secret === ("");', "const a = `sig` === secret;", "const a = secretary === x;",
  "const a = x === fn(secret);", 'const a = x === cfg["secret"];', "const a = x === cfg.secret.trim();", "const a = p === q === c.secret;",
  "const a = x === cfg.secret!;", "const a = cfg.secret! === x;", "const a = x === cfg.secret as string;", "if (x) secret === y\nfoo()",
  "const a = foo(\n  1).secret\n  === x;", "const a = { k: secret === b, l: [apiKey !== c] };", "const a = (p: string) => p === secret;",
  "const a = `${x.secret === y}`;", "// x.secret === y\nconst a = 'x.secret === y';",
  "const a = db.sql`SELECT a FROM ${t}`;", "const a = Prisma.sql`SELECT a FROM ${t}`;", "const a = sql(`SELECT a FROM ${t}`);", "const a = sql<Row>`SELECT a FROM ${t}`;", "const a = Prisma.sql<Row>`SELECT a FROM ${t}`;", "const a = sql<Row>(`SELECT a FROM ${t}`);",
  "const a = `x ${`SELECT a FROM ${t}`} y`;", "const a = `SELECT a FROM ${t.replace(/'/g, \"''\")}`;", "const a = `SELECT a FROM t`;",
  "const a = `SELECT${c} FROM t`;", "const a = `SELECT a FROMAGE ${t}`;", "const a = `\n  update ${t}\n  set a = 1`;", "const a = `insert into ${t}`;",
  "const a = `${ids.map((i) => { return `'${i}'`; })} GROUP BY ${c}`;",
];

/** Cast shapes the custody rule file's own cases leave out. */
const CAST_SHAPES = [
  "const a = y as () => void as any;",
  "const a = x++ as any;",
  "const a = 1\n`t` as any",
  "import q from \"m\"\n<any>x",
  "import q from \"m\"\n(x) as any",
  "const a = <any>() => v;",
  "const a = <CustodyTagged>() => v;",
  "const a = y ||\n new C() as any;",
  "const a = y ||\n await x as any;",
  "type K = { readonly [K in keyof T as any]?: T };",
  "const a = x as any[];",
  "const a = x as CustodyTagged<T>;",
  "const a = x as ns.CustodyTagged;",
  "const a = x as (any);",
  "const a = x as any | string;",
  "const a = x as | any;",
  "const a = x as A & CustodyTagged;",
  "const a = x as keyof any;",
  "const a = x as any < y;",
  "const a = x as CustodyTagged < y;",
  "const a = x as any\n[1];",
  "const a = x! as any;",
  "const a = x as const as any;",
  "const a = x as A<B> as any;",
  "const a = x as unknown[] as CustodyTagged;",
  "const a = o.default as any;",
  "const a = o.new as any;",
  "const a = new Foo() as any;",
  "const a = new\nFoo() as any;",
  "const a = await\nx as any;",
  "const a = p +\nq as any;",
  "const a = p <<\nq as any;",
  "const a = p >>\nq as any;",
  "const a = p >>>\nq as any;",
  "const a = !\nq as any;",
  "const a = [x in y as any];",
  "type M<T> = { [K in keyof T as any]: T[K] };",
  "const a = y\nas any;",
  "import a from \"b\"\nf(a as any)",
  "import a from \"b\"\nlet c\nc as any",
  "import { x as any } from \"m\";",
  "export * as any from \"m\";",
  "export type { x as CustodyTagged };",
  "const a = f(<any>x);",
  "const a = <any[]>x;",
  "const a = <Array<any>>x;",
  "const a = <any>(x);",
  "return <CustodyTagged>x;",
  "const a = `${x as any}`;",
  "const a = x as any satisfies T;",
  "const a = (x as any).y;",
  "const a = x as any as string;",
  "const a = x as any extends B ? 1 : 2;",
  "function f<T = any>(a: <U>(u: U) => any) {}",
  "const a = {\n  b: 1,\n} as any;",
  "const a = () => {\n  return 1;\n} \n",
  "const a = foo<any>(x);",
  "const a: any = x;",
  "const a = x?.y\n  .z() as any;",
  "const a = <any><unknown>x;",
  "const a = x as typeof any;",
  "const a = x as any\nfoo()",
  "const a = x as any!;",
];

/** Makes `apps/checks` a `FinancialWorker`, which attaches the custody cast rule. */
const FINANCE: Parameters<typeof archWith>[0] = {
  "pragma.ts": [["packs: [ArchPropertyPack]", "packs: [ArchPropertyPack, FinancePropertyPack]"]],
  "apps/checks/pragma.ts": [["archetype: DomainWorker", "archetype: FinancialWorker"]],
};

const ALLOW_ORIGIN = "access-control-allow-origin";
const N = `"${ALLOW_ORIGIN}"`;
/** CORS shapes beyond the rule files' cases: parents, computed keys, arrays, casts and line breaks. */
const CORS_SHAPES = [
  `h?.set(${N}, o);`, `const f = (o: RegisteredOrigin) => h?.set(${N}, o);`, `const f = (o: RegisteredOrigin) => h.set(${N}, o, true);`,
  `class A { constructor(private o: RegisteredOrigin) { h.set(${N}, o) } }`, `function a(o: RegisteredOrigin) {}\nh.set(${N}, o);`,
  `const a = [${N}, x];`, `const a = [${N}, -1, ...y, !z];`, `const a = [${N}, a && b];`, `const a = { [${N}]: "*" };`, `const a = { ${N}: x, other: "*" };`,
  `f(${N}); g("*");`, `f(a ?? ${N}, "*");`, `const N = ${N}, M = "*";`, `const a = k ? ${N} : "*";`, `switch (n) { case ${N}: return "*"; }`,
  `h[${N}] ??= "*";`, `const v = h[${N}] ?? "*";`, `h\n  .set(\n    ${N},\n    "*",\n  );`,
  "function cors() {}", "const a = { cors() { return 1 } };", "new cors();", "const a = x ? cors() : y;", "app\n  .use(x)\n  .cors();",
  'cors({ origin });', 'cors({ a: { origin: "a.com" } });', 'cors({ origin: ["a", "*"] });', "cors`x`;",
  "const a = x as unknown as RegisteredOrigin;", "const a = x as RegisteredOrigin[];", "const a = x as Promise<RegisteredOrigin> | y;",
  "const a = x as A & RegisteredOrigin;", "const a = b ||\n c as RegisteredOrigin;", "const a = await\n x\n .y() as RegisteredOrigin;",
  "const a = x\n as RegisteredOrigin;", 'import { a as RegisteredOrigin } from "m";', "const a = <A | RegisteredOrigin>x;", "f<RegisteredOrigin>(x);",
];

const UNREVIEWED_TAG = `on:
  push:
    tags: ["v*"]
jobs:
  test: { runs-on: x, steps: [{ run: make }] }
  release:
    steps:
      - run: ./scripts/deploy.sh
        env: { TOKEN: "\${{ secrets.DEPLOY_TOKEN }}" }
`;
const HARDENED_TAG = UNREVIEWED_TAG.replace("  release:\n    steps:\n", "  release:\n    environment: production\n    steps:\n      - run: git merge-base --is-ancestor HEAD origin/main\n");
const BRANCH_SECRET = `on:
  push:
    branches: ["**"]
jobs:
  build:
    steps:
      - run: ./build.sh
        env: { KEY: "\${{ secrets.CACHE_KEY }}" }
`;
const workflow = (source: string) =>
  verifyVirtualWorkflows({ ".github/workflows/w.yml": source }).map((f) => `${f.slug}:${f.line}`);

describe("shipped ast-grep rules in memory", () => {
  // admits: integration: two live matchers of one rule must agree, and only running the real ast-grep shows what the rule files match
  test("report exactly what ast-grep reports", () => {
    const casesOf = (id: string) => readFileSync(join(REPO_ROOT, `rule-tests/${id}-test.yml`), "utf8").split(/^---$/m).flatMap((doc) => {
      const spec = parse(doc) as { valid: string[]; invalid: string[] };
      return [...spec.valid, ...spec.invalid];
    });
    const cases = ["sec-empty-secret-compare", "sec-raw-sql-interpolation"].flatMap(casesOf);
    const cors = [...new Set([...["sec-no-wildcard-cors", "sec-no-unvalidated-origin-reflect"].flatMap(casesOf), ...CORS_SHAPES])];
    const casts = [...casesOf("finance-no-custody-cast"), ...CAST_SHAPES];
    const files = Object.fromEntries([
      ...casts.flatMap((s, i) => [[`apps/checks/src/cast-${i}.ts`, s], [`apps/checks/src/cast-view-${i}.tsx`, s]]),
      ...[...cases, ...SHAPES].map((s, i) => [`apps/checks/src/case-${i}.ts`, s]),
      ...cors.flatMap((s, i) => [[`apps/gateway/src/case-${i}.ts`, s], [`apps/gateway/src/view-${i}.tsx`, s]]),
    ]);
    const root = repo(archWith({
      ...FINANCE,
      ...files,
      "apps/checks/src/deep/er/a.ts": BAD_SECRET, "apps/checks/src/view.tsx": BAD_SECRET, "apps/checks/lib/a.ts": BAD_SECRET,
      "apps/checks/src/test/a.ts": BAD_SECRET, "apps/agents/src/a.ts": BAD_SECRET,
      "apps/gateway/src/test/a.tsx": "cors();", "apps/gateway/lib/a.ts": "cors();",
    }));
    const ws = loadV2Workspace(root);
    const key = (h: { file: string; line: number; ruleId: string }) => `${h.file}:${h.line}:${h.ruleId}`;
    const sorted = (hits: ReturnType<typeof matchShippedRules>) => [...new Set(hits.map(key))].sort();
    const native = sorted(scanAstGrep(root, ws));
    expect(native.length).toBeGreaterThan(150);
    expect(sorted(matchShippedRules(ws))).toEqual(native);
  }, 60_000);

  // admits: boundary-io: the lexer only counts brackets, so source from an untrusted host can reach the matcher unpaired
  test("unpaired brackets do not throw", () => {
    expect(() => verifyVirtualRepo(archWith({ "apps/gateway/src/broken.ts": ") as RegisteredOrigin ) { ; [" }))).not.toThrow();
  });

  // admits: integration: the browser entry must feed the matcher into the override engine, and defer to a host that ran ast-grep
  test("verifyVirtualRepo judges the matches, and a host's own hits replace them", () => {
    const files = archWith({
      "apps/checks/src/auth.ts": `// @pragma-allow arch-ast-rule-violation: legacy webhook\n${BAD_SECRET}`,
      "apps/checks/src/db.ts": `\n${BAD_SQL}`,
    });
    const res = verifyVirtualRepo(files);
    expect(res.errors.map((f) => [f.symbol, f.file, f.line])).toEqual([["sec-raw-sql-interpolation", "apps/checks/src/db.ts", 2]]);
    expect(res.warnings.map((f) => f.symbol)).toEqual(["sec-empty-secret-compare"]);
    expect(verifyVirtualRepo(files, { astGrepHits: [] }).findings).toEqual([]);
  });
});

describe("GitHub Actions workflows in memory", () => {
  // admits: algorithmic: a tag deploy needs both the environment gate and the ancestry check, on every deploying job
  test("an unreviewed tag deploy is reported at its job", () => {
    expect(workflow(UNREVIEWED_TAG)).toEqual(["ci-unreviewed-tag-deploy:6"]);
    expect(workflow(HARDENED_TAG)).toEqual([]);
    expect(workflow(HARDENED_TAG.replace("merge-base --is-ancestor", "log"))).toEqual(["ci-unreviewed-tag-deploy:6"]);
    expect(workflow(UNREVIEWED_TAG.replace('push:\n    tags: ["v*"]', "push:\n    branches: [main]"))).toEqual([]);
  });

  // admits: algorithmic: which triggers let unreviewed code run, and which jobs a secret reaches, are decided from several fields together
  test("a secret readable from any branch is reported, per job", () => {
    const red = ["ci-unprotected-secret-workflow:5"];
    const main = BRANCH_SECRET.replace('"**"', "main");
    expect(workflow(BRANCH_SECRET)).toEqual(red);
    expect(workflow(main)).toEqual([]);
    expect(workflow(main.replace("jobs:", "  pull_request:\njobs:"))).toEqual(["ci-unprotected-secret-workflow:6"]);
    expect(workflow(BRANCH_SECRET.replace("    steps:", "    environment: { name: ci }\n    steps:"))).toEqual([]);
    expect(workflow(BRANCH_SECRET.replace("CACHE_KEY", "GITHUB_TOKEN"))).toEqual([]);
    expect(workflow(BRANCH_SECRET.replace('branches: ["**"]', 'tags: ["v*"]'))).toEqual([]);
    expect(workflow('on: push\nenv: { K: "${{ secrets.K }}" }\njobs:\n  a: { environment: prod }\n  b: { steps: [] }\n')).toEqual(["ci-unprotected-secret-workflow:5"]);
    expect(workflow("on: pull_request\njobs:\n  call: { uses: ./x.yml, secrets: inherit }\n")).toEqual(["ci-unprotected-secret-workflow:3"]);
  });

  // admits: algorithmic: the expression tokenizer decides what reads the secrets context; each row is a way to read the context, or a lookalike that reads nothing. The double-quoted rows are defensive: GitHub itself requires single quotes.
  test("sees every way an expression reads secrets, and no lookalike", () => {
    const verdict = (value: string) =>
      workflow(BRANCH_SECRET.replace('"${{ secrets.CACHE_KEY }}"', JSON.stringify(value))).length > 0 ? "fail" : "pass";
    const reads = [
      "${{ secrets['K'] }}", '${{ secrets["K"] }}', "${{ secrets[ 'K' ] }}", "${{ toJSON(secrets) }}", "${{ secrets[matrix.name] }}",
      "${{ SECRETS.* }}", "${{ secrets.K || secrets.GITHUB_TOKEN }}", "${{ secrets.GITHUB_TOKEN || secrets['K'] }}",
      "${{ format('{0}', secrets.K) }}", "${{ format('}}', secrets.K) }}", "${{ github.sha }} and ${{ secrets.K }}",
    ];
    const lookalikes = [
      '${{ secrets["GITHUB_TOKEN"] }}', "${{ secrets['GITHUB_TOKEN'] }}", "${{ secrets . github_token }}", "${{ needs.secrets.outputs.K }}",
      "${{ inputs . secrets }}", "${{ fromJSON(inputs.x).secrets.K }}", "${{ steps.import-secrets.outputs.K }}",
      "${{ contains(github.ref, 'secrets.K') }}", "${{ github.sha }} then secrets.K",
    ];
    expect(reads.map((v) => `${v} ${verdict(v)}`)).toEqual(reads.map((v) => `${v} fail`));
    expect(lookalikes.map((v) => `${v} ${verdict(v)}`)).toEqual(lookalikes.map((v) => `${v} pass`));
  });

  // admits: boundary-io: text typed into an editor is often half-written YAML, which must be a finding and never a pass or a throw
  test("a workflow that cannot be read fails closed, and other files are ignored", () => {
    for (const bad of ["on: [push\n  : :", "a: *missing", "- a list", ""]) expect(workflow(bad), bad).toEqual(["ci-workflow-unparseable:1"]);
    expect(verifyVirtualWorkflows({ ".github/dependabot.yml": "- x", "docs/.github/workflows/a.yml": "- x" })).toEqual([]);
  });
});

// admits: boundary-io: the bundle a browser loads must hold every check, and stay fast enough to run on each keystroke
test("the browser bundle runs every disclosure check on an edited repository within 15 ms", async () => {
  const built = await Bun.build({ entrypoints: [join(REPO_ROOT, "src/core/browser.ts")], target: "browser", external: ["node:*"] });
  const code = await built.outputs[0]!.text();
  expect(code).not.toMatch(/["']node:|\brequire\(|\bBun\.|\bprocess\./);
  const bundle = (await import(join(repo({ "bundle.mjs": code }), "bundle.mjs"))) as typeof Browser;

  const rpc = 'door: "srn:door:olympus-checks/rpc",';
  const files = archWith({
    "pragma.ts": [['id: "srn:obj:checks/run",', 'id: "srn:obj:checks/run", privateFields: ["salary"],']],
    "apps/checks/pragma.ts": [
      [rpc, `${rpc} admin: true, deprecated: { sunsetBefore: "2026-12-01" }, queryObject: CheckRun, sortableFields: ["salary"],`],
      ["  doors: {", '  clients: { test: defineClient({ to: "srn:res:acme/service/acme", via: "https", dynamicHost: true, serviceIdentity: true }) },\n  doors: {'],
    ],
    "apps/checks/src/auth.ts": BAD_SECRET,
    "apps/checks/src/db.ts": BAD_SQL,
    ".github/workflows/release.yml": UNREVIEWED_TAG,
    ".github/workflows/ci.yml": BRANCH_SECRET,
  });
  const nowMs = Date.parse("2026-12-29T00:00:00Z");
  const check = () => [
    ...bundle.verifyVirtualRepo(files, { nowMs }).errors.map((f) => (f.slug === "arch-ast-rule-violation" ? f.symbol : f.slug)),
    ...bundle.verifyVirtualWorkflows(files).map((f) => f.slug),
  ];
  expect(check().sort()).toEqual([
    "ci-unprotected-secret-workflow", "ci-unreviewed-tag-deploy", "sec-default-admin-inherited", "sec-deprecated-door-expired",
    "sec-dynamic-host-credential", "sec-empty-secret-compare", "sec-private-field-queryable", "sec-raw-sql-interpolation",
  ]);
  // The fastest of several runs: a busy machine can only slow a run down.
  const times = Array.from({ length: 20 }, () => {
    const started = performance.now();
    check();
    return performance.now() - started;
  });
  expect(Math.min(...times)).toBeLessThan(15);
}, 60_000);
