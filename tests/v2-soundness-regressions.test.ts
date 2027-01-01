import { describe, expect, test } from "bun:test";
import type { GraphV1 } from "../src/contracts/index";
import { verifyVirtualRepo } from "../src/core/browser";
import { financeWith } from "./support/finance-estate";

type Changes = Parameters<typeof financeWith>[0];

const EXECUTE = "apps/ledger/src/execute.ts";
const ADAPTER = "apps/errands/src/adapters/checkout.ts";
const slugs = (changes: Changes): string[] => [...new Set(verifyVirtualRepo(financeWith(changes)).errors.map((f) => f.slug))].sort();
const execute = (body: string, more: Record<string, string> = {}): string[] => slugs({ [EXECUTE]: body, ...more });

const MINT = `const mintHold = verifier({ name: "mint", to: "srn:obj:payments/payment#reserved" }, reserve);\n`;
const RAIL = "return executePaymentRail({ amountMinor: hold.amountMinor });";
const KEYED = `await writeReconcileKey(k); ${RAIL}`;
const HOLD = `hold: Minted<SpendHold, "reserved">`;

describe("a payment amount is minted in the scope that spends it", () => {
  const unminted: readonly (readonly [string, string])[] = [
    ["an inner const hides the minted parameter", `export async function charge(${HOLD}) { const f = async () => { const hold = req.body.amount; ${KEYED} }; return f(); }`],
    ["a sibling function's minted binding", `const a = (${HOLD}) => hold.id;\nexport async function charge(req: Req) { const hold = req.body.amount; ${KEYED} }`],
    ["an unannotated parameter hides an outer mint", `declare const ${HOLD};\nexport const charge = async (hold) => { ${KEYED} };`],
    ["a destructured name hides an outer mint", `declare const ${HOLD};\nexport async function charge(req: Req) { const { hold } = req.body; ${KEYED} }`],
    ["a loop variable hides an outer mint", `declare const ${HOLD};\nexport async function charge(xs: Raw[]) { for (const hold of xs) { ${KEYED} } }`],
    ["a caught value hides an outer mint", `declare const ${HOLD};\nexport async function charge() { try { go(); } catch (hold) { ${KEYED} } }`],
    ["a mint handed to flatMap is lost after map", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.map((h) => raw), Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a recovered value is not a mint", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.catchAll(() => Effect.succeed(raw)), Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a local function named verifier mints nothing", `const verifier = (spec, impl) => impl;\n${MINT}export const charge = Effect.fn(function* (raw) { const hold = yield* mintHold(raw); yield* writeReconcileKey(k); ${RAIL} });`],
    ["a shadowed mint factory mints nothing", `${MINT}export const charge = Effect.fn(function* (raw, mintHold) { const hold = yield* mintHold(raw); yield* writeReconcileKey(k); ${RAIL} });`],
    ["a renamed destructured field", `declare const ${HOLD};\nexport async function charge(req: Req) { const { amount: hold } = req.body; ${KEYED} }`],
    ["a second declarator", `declare const ${HOLD};\nexport async function charge(raw) { const a = 1, hold = raw; ${KEYED} }`],
    ["a method body", `declare const ${HOLD};\nclass Pay { async charge(hold): Promise<{ ok: true }> { ${KEYED} } }`],
    ["a loop with no braces", `declare const ${HOLD};\nexport function charge(xs) { writeReconcileKey(k); for (const hold of xs) executePaymentRail(hold); }`],
    ["a mint behind a ternary", `${MINT}export const charge = Effect.fn(function* (raw) { const hold = ok ? yield* mintHold(raw) : raw; yield* writeReconcileKey(k); ${RAIL} });`],
    ["a mint held in a reassignable name", `${MINT}export const charge = Effect.fn(function* (raw) { let hold = yield* mintHold(raw); hold = raw; yield* writeReconcileKey(k); ${RAIL} });`],
    ["a mint annotated as something wider", `${MINT}export const charge = Effect.fn(function* (raw) { const hold: SpendHold = yield* mintHold(raw); yield* writeReconcileKey(k); ${RAIL} });`],
    ["a function type declares no value", `type Pay = (${HOLD}) => void;\nexport async function charge(hold) { ${KEYED} }`],
    ["an effect that was never run is not a value", `${MINT}export const charge = async (raw) => { const hold = mintHold(raw); ${KEYED} };`],
  ];
  // admits: algorithmic: bindings were collected per file with no scope, so any one minted name cleared every use of that name
  test.each(unminted)("refused: %s", (_name, source) => {
    expect(execute(source)).toEqual(["finance-amount-unminted"]);
  });

  const minted: readonly (readonly [string, string])[] = [
    ["yield* of a local verifier", `${MINT}export const charge = Effect.fn(function* (raw) { const hold = yield* mintHold(raw); yield* writeReconcileKey(k); ${RAIL} });`],
    ["yield* of a named effect", `${MINT}export const charge = Effect.fn(function* (raw) { const eff = mintHold(raw); const hold = yield* eff; yield* writeReconcileKey(k); ${RAIL} });`],
    ["a flatMap callback in a pipe", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.tapError(log), Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a data-first flatMap callback", `${MINT}export const charge = (raw) => Effect.flatMap(mintHold(raw), (hold) => { writeReconcileKey(k); ${RAIL} });`],
    ["a verifier handed to flatMap by name", `${MINT}export const charge = (raw) => decode(raw).pipe(Effect.flatMap(mintHold), Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a mint inside its own pipe", `${MINT}export const charge = Effect.fn(function* (raw) { const hold = yield* mintHold(raw).pipe(Effect.withSpan("mint")); yield* writeReconcileKey(k); ${RAIL} });`],
    ["a statement that ends at a line break", `${MINT}export const charge = Effect.fn(function* (raw) {\n  const hold = yield* mintHold(raw)\n  yield* writeReconcileKey(k)\n  ${RAIL}\n})`],
    ["a call chain continued on the next line", `${MINT}export const charge = (raw) =>\n  mintHold(raw)\n    .pipe(Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }))`],
    ["the callback of map itself", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.map((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a failure mapped to another failure", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.catchTag("X", () => Effect.fail(e)), Effect.flatMap((hold) => { writeReconcileKey(k); ${RAIL} }));`],
    ["a generator callback", `${MINT}export const charge = (raw) => mintHold(raw).pipe(Effect.flatMap(function* (hold) { writeReconcileKey(k); ${RAIL} }));`],
    ["a field of a minted value held in a const", `export async function charge(${HOLD}) { await writeReconcileKey(k); const amount = hold.amountMinor; const { amountMinor } = hold; return executePaymentRail({ amount, amountMinor }); }`],
    ["type arguments with commas", `export async function charge(${HOLD}) { const seen: Map<string, Hold> = new Map<string, Hold>(); await writeReconcileKey(k); ${RAIL} }`],
    ["an annotated name in an inner scope", `export async function charge(req: Req) { const g = async (${HOLD}) => { ${KEYED} }; return g; }`],
    ["a destructured field typed as the brand", `interface Input { ${HOLD} }\nexport async function charge({ hold }: Input) { ${KEYED} }`],
    ["an inner name that hides nothing after its block", `export async function charge(${HOLD}) { { const hold = 1; log(hold); } ${KEYED} }`],
  ];
  // admits: algorithmic: the types infer the brand from a verifier, so demanding an annotation refused correct Effect code
  test.each(minted)("accepted: %s", (_name, source) => {
    expect(execute(source)).toEqual([]);
  });

  // admits: integration: the mint usually sits in its own module; the import is resolved across the parsed files of the repository
  test("an imported verifier mints, and an imported plain function does not", () => {
    const use = `import { mintHold } from "./mint.js";\nexport const charge = Effect.fn(function* (raw) { const hold = yield* mintHold(raw); yield* writeReconcileKey(k); ${RAIL} });`;
    expect(execute(use, { "apps/ledger/src/mint.ts": `export ${MINT}` })).toEqual([]);
    expect(execute(use, { "apps/ledger/src/mint.ts": "export const mintHold = (raw) => Effect.succeed(raw);" })).toEqual(["finance-amount-unminted"]);
  });
});

describe("clients wired through Hera.createWorker are compared with pragma.ts", () => {
  const ESTATE = {
    "pragma.ts": `export const Open = defineArchetype("Open", { summary: "No limits.", graph: {}, overrides: { mode: "deny" } });`,
    "apps/a/pragma.ts": `export default defineService("a", { archetype: Open, isolatedFrom: ["vault"], clients: {
  ledger: defineClient({ to: "srn:svc:ledger" }), mail: defineClient({ to: "srn:svc:mail" }) }, owns: { durableObjects: [defineDurableObject({ binding: "OWN", className: "Own", jurisdiction: "us" })] } });`,
    "apps/a/wrangler.json": JSON.stringify({ name: "a", services: [{ binding: "LEDGER", service: "ledger" }, { binding: "MAIL", service: "mail" }, { binding: "VAULT", service: "vault" }],
      durable_objects: { bindings: [{ name: "OWN", class_name: "Own" }] } }),
  };
  const edge = (to: string, provenance?: string) => ({
    id: `calls:srn:svc:a->${to}`, type: "calls", from: "srn:svc:a", to, via: "binding", ...(provenance ? { provenance } : {}),
    declarations: [{ path: "apps/a/src/v1.ts", line: 1 }],
  });
  const DECLARED = [edge("srn:svc:ledger", "declared"), edge("srn:svc:mail", "declared")];
  const worker = (handler: string) => `export default Hera.createWorker<Env>()(service, { rpc: (ctx, input) => ${handler} },
  { clients: { ledger: (env: Env) => Hera.rpcClient(env.LEDGER), mail: (env: Env) => Hera.rpcClient(env.MAIL) } });\n`;
  const lint = (source: string, edges: readonly unknown[] = DECLARED, files: Record<string, string> = {}): string[] => {
    const graph = { schema_version: "1.0.0-alpha1", source: "t", generated_at: "1970-01-01T00:00:00.000Z", nodes: [], edges, transitions: [] } as unknown as GraphV1;
    return verifyVirtualRepo({ ...ESTATE, "apps/a/src/index.ts": source, ...files }, { graph }).errors.map((f) => `${f.slug}|${f.symbol}`);
  };
  const BOTH = "ctx.clients.ledger.record(input).pipe(Effect.zip(ctx.clients.mail.send(input)))";

  // admits: algorithmic: with no v1 client the declarations were compared with themselves, so a dead client could never be stale
  test("a declared client no handler reads is stale", () => {
    expect(lint(worker(BOTH))).toEqual([]);
    expect(lint(worker("ctx.clients.ledger.record(input)"))).toEqual(["arch-declaration-stale|mail"]);
  });

  // admits: algorithmic: one v1 client made every client wired by createWorker look stale
  test("one v1 client beside createWorker does not make the wired clients stale", () => {
    expect(lint(worker("ctx.clients.mail.send(input)"), [edge("srn:svc:ledger"), edge("srn:svc:mail", "declared")])).toEqual([]);
  });

  // admits: algorithmic: a client bag read by destructuring or passed on whole must not be reported as dead
  test("destructured and forwarded client bags count as reads", () => {
    expect(lint(worker("{ const { ledger, mail } = ctx.clients; return ledger.record(mail); }"))).toEqual([]);
    expect(lint(worker("helper(ctx.clients)"))).toEqual([]);
    expect(lint(worker("run(ctx, input)"), DECLARED, { "apps/a/src/run.ts": "export const run = ({ clients }, input) => clients.ledger.record(clients.mail);" })).toEqual([]);
  });

  const rogue: readonly (readonly [string, string, string])[] = [
    ["a bound service", "Hera.rpcClient(env.VAULT)", "srn:svc:vault"],
    ["a binding no config declares", "Hera.rpcClient(env.ROGUE)", "env.ROGUE"],
    ["a lazy binding", "Hera.rpcClient(() => this.env.VAULT)", "srn:svc:vault"],
    ["an indexed binding", 'Hera.rpcClient(env["VAULT"])', "srn:svc:vault"],
    ["a binding held in a constant", "run(() => { const v = ctx.env.VAULT; return Hera.rpcClient(v); })", "srn:svc:vault"],
    ["a binding read from another name", "((e: Env) => Hera.rpcClient(e.VAULT))", "srn:svc:vault"],
    ["a fallback binding", "Hera.rpcClient(env.LEDGER ?? env.VAULT)", "srn:svc:vault"],
    ["a destructured binding", "run(() => { const { VAULT: v } = env; return Hera.rpcClient(v); })", "srn:svc:vault"],
  ];
  // admits: algorithmic: a raw rpcClient call reaches a service that pragma.ts never names
  test.each(rogue)("an undeclared rpcClient on %s is reported", (_name, call, symbol) => {
    expect(lint(`${worker(BOTH)}export const rogue = () => ${call};\n`)).toContain(`arch-declaration-missing|${symbol}`);
  });

  // admits: algorithmic: an import alias hides the callee's name from a scan by name
  test("an rpcClient imported under another name is still read", () => {
    expect(lint(`import { rpcClient as rpc } from "@sibylline-labs/hera/rpc";\n${worker(BOTH)}export const rogue = () => rpc(env.VAULT);\n`)).toContain("arch-declaration-missing|srn:svc:vault");
  });

  // admits: algorithmic: the isolation rule judged only declared clients and v1 clients
  test("an undeclared rpcClient is judged by isolatedFrom, and a declared factory may not reach another service", () => {
    expect(lint(`${worker(BOTH)}export const rogue = () => Hera.rpcClient(env.VAULT);\n`)).toContain("arch-isolated-call|srn:svc:vault");
    expect(lint(worker(BOTH).replace("env.MAIL", "env.VAULT"))).toContain("arch-declaration-missing|srn:svc:vault");
  });

  // admits: algorithmic: a tenant Durable Object stub and a declared binding are not undeclared services
  test("rpcClient on a tenant stub or a declared binding is not reported", () => {
    expect(lint(`${worker(BOTH)}export const ok = (tenant) => [Hera.rpcClient(tenant), Hera.rpcClient(env.LEDGER), Hera.rpcClient(env.OWN.get(id))];\n`)).toEqual([]);
  });
});

describe("zones keep Hera's outbound primitives out", () => {
  const imports: readonly (readonly [string, string, string])[] = [
    ["bffClient", 'import { bffClient } from "@sibylline-labs/hera/v1";', "bffClient"],
    ["rpcBoundary", 'import { rpcBoundary as r } from "@sibylline-labs/hera/v1";', "rpcBoundary"],
    ["queueClient", 'import { queueClient } from "../boundary";', "queueClient"],
    ["rpcClient", 'import { rpcClient } from "@sibylline-labs/hera/rpc";', "rpcClient"],
    ["HeraV1", 'import { HeraV1 } from "@sibylline-labs/hera/v1";', "HeraV1"],
    ["a namespace import", 'import * as V1 from "@sibylline-labs/hera/v1";', "@sibylline-labs/hera/v1"],
    ["a dynamic import", 'export const m = () => import("@sibylline-labs/hera/v1");', "@sibylline-labs/hera/v1"],
  ];
  // admits: algorithmic: both shipped liquid zones listed defineClient alone, so every other client primitive could be imported
  test.each(imports)("%s is refused in both shipped zones", (_name, source, symbol) => {
    for (const archetype of ["LiquidAdapter", "LiquidZone"]) {
      const res = verifyVirtualRepo(financeWith({ [ADAPTER]: source, "apps/errands/src/adapters/pragma.ts": [["LiquidAdapter", archetype]] }));
      expect(res.errors.map((f) => `${f.slug}|${f.symbol}`)).toEqual([`zone-import-forbidden|${symbol}`]);
    }
  });

  // admits: algorithmic: the Hera namespace reaches rpcClient with no import a forbid list can name
  test("Hera.rpcClient called in a zone is an outbound client", () => {
    expect(slugs({ [ADAPTER]: 'import { Hera } from "@sibylline-labs/hera";\nexport const c = (env) => Hera.rpcClient(env.LEDGER);' })).toEqual(["zone-client-forbidden"]);
  });
});

describe("a Python file that cannot be read is reported", () => {
  const BROKEN = 'x = "open\n';
  const found = (files: Record<string, string>) =>
    verifyVirtualRepo(financeWith(files)).findings.map((f) => `${f.tier}|${f.slug}|${f.service}|${f.file}`);

  // admits: algorithmic: only TypeScript was checked, so a broken Python file dropped out of the run with no finding
  test("in a zone, under an archetype that denies overrides, and elsewhere under a pragma.ts", () => {
    expect(found({ "apps/errands/src/adapters/a.py": BROKEN })).toEqual(["error|source-unreadable|errands|apps/errands/src/adapters/a.py"]);
    expect(found({ "apps/ledger/src/a.py": BROKEN })).toEqual(["error|source-unreadable|pay-ledger|apps/ledger/src/a.py"]);
    expect(found({ "apps/errands/src/a.py": BROKEN })).toEqual(["warn|source-unreadable|errands|apps/errands/src/a.py"]);
    expect(found({ "tools/a.py": BROKEN })).toEqual(["warn|source-unreadable|estate|tools/a.py"]);
    expect(found({ "apps/ledger/src/a.py": 'x = "closed"\n' })).toEqual([]);
  });

  // admits: algorithmic: a file no pragma.ts sits above is not governed by one
  test("outside every pragma.ts directory it is not reported", () => {
    expect(verifyVirtualRepo({ "apps/a/pragma.ts": 'export default defineZone({ name: "z", archetype: LiquidZone });', "tools/a.py": BROKEN }).findings
      .filter((f) => f.slug === "source-unreadable")).toEqual([]);
  });
});
