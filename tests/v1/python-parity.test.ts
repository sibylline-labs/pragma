import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { V1CallEdge, V1Observations } from "../../src/contracts/v1/index";
import {
  assembleV1Graph,
  diffV1Graphs,
  GraphV1Schema,
  parseV1Sources,
  renderV1DiffHtml,
  renderV1DiffJson,
  renderV1DiffMarkdown,
  renderV1DiffMermaid,
  renderV1DiffText,
  renderV1Html,
  renderV1Json,
  renderV1Mermaid,
  V1_DIFF_COMMENT_MARKER,
  verifyV1,
  type SourceFileInput,
} from "../../src/core/v1/index";
import { loadV1Workspace } from "../../src/io/v1/index";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const PY_ESTATE_DIR = join(REPO_ROOT, "tests/fixtures/v1/python-estate");
const PY_TORTURE_FILE = join(REPO_ROOT, "tests/fixtures/v1/torture-tests/07-python-fastapi.py");
const BIN_V1 = join(REPO_ROOT, "bin/pragma-v1.ts");
const BIN_MAIN = join(REPO_ROOT, "bin/pragma.ts");
const ACTION_SCRIPT = join(REPO_ROOT, "scripts/action-run.ts");

const scratchBase = join(REPO_ROOT, "data/scratch");
mkdirSync(scratchBase, { recursive: true });
const tempDirs: string[] = [];

afterAll(() => {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
});

function runBun(script: string, args: readonly string[]) {
  const env = { ...process.env };
  delete env.BUN_CONFIG_VERBOSE_FETCH;
  const r = spawnSync("bun", ["--no-env-file", "--config=/dev/null", script, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function git(cwd: string, args: readonly string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return (r.stdout ?? "").trim();
}

const SHARED_CONTRACTS_PY: SourceFileInput = {
  path: "packages/acme-contracts/src/acme_contracts/models.py",
  service: "acme-contracts",
  lang: "py",
  source: `
from typing import Generic, NewType, TypeVar
T = TypeVar("T")

SessionObj = define_object(
    id="srn:obj:acme-auth/Session",
    states={"raw": "entry", "verified": {"kind": "minted", "owner": "acme-auth"}},
    order=["raw", "verified"],
)

# @pragma:obj srn:obj:acme-auth/Session#raw@1 (entry)
RawSessionToken = NewType("RawSessionToken", str)

# @pragma:obj srn:obj:acme-auth/Session#verified@1 (minted: acme-auth)
class VerifiedSession:
    user_id: str

# @pragma:obj srn:obj:acme-auth/AdminSession#verified@1 (minted: acme-auth, terminal)
class AdminSession:
    admin_id: str

# @pragma:obj srn:obj:acme-billing/Invoice#issued@1 (minted: acme-billing, terminal)
class IssuedInvoice:
    invoice_id: str

# @pragma:obj srn:obj:acme-billing/CreateReq#raw@1 (entry)
class CreateReq:
    amount: int

# @pragma:wire srn:wire:acme-billing/ApiEnvelope@1
class ApiEnvelope(Generic[T]):
    data: T
`,
};

const SHARED_CONTRACTS_BARREL: SourceFileInput = {
  path: "packages/acme-contracts/src/acme_contracts/__init__.py",
  service: "acme-contracts",
  lang: "py",
  source: `
from .models import (
    AdminSession,
    ApiEnvelope,
    CreateReq,
    IssuedInvoice,
    RawSessionToken,
    SessionObj,
    VerifiedSession,
)
`,
};

describe("Python pure-AST parity: OSS FastAPI/Pydantic estate & renderers", () => {
  // admits: integration: loads real on-disk FastAPI/Pydantic fixture monorepo and 07-python-fastapi.py through loadV1Workspace -> assembleV1Graph -> verifyV1 -> JSON/Mermaid/HTML/diff renderers
  test("extracts_python_torture_fixture_and_multi_service_fastapi_estate", () => {
    const ws = loadV1Workspace(PY_ESTATE_DIR, { includeTests: true, sourceName: "acme-python-estate" });
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);

    expect(verified.errors).toEqual([]);
    expect(verified.warnings).toEqual([]);

    const { graph } = assembled;
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const callById = new Map(graph.edges.filter((e): e is V1CallEdge => e.type === "calls").map((e) => [e.id, e]));

    expect(nodeById.get("srn:wire:acme-billing/ApiEnvelope@1")?.kind).toBe("wire");
    expect(nodeById.get("srn:wire:acme-billing/ApiEnvelope@1")?.refusals).toEqual([
      { code: "rate_limited", retryable: true },
      { code: "unauthorized", retryable: false },
    ]);
    expect(nodeById.get("srn:door:acme-billing/create-invoice")?.accepts).toEqual(["srn:obj:acme-auth/Session#verified@1"]);
    expect(nodeById.get("srn:door:acme-billing/create-invoice")?.returns).toEqual(["srn:obj:acme-billing/Invoice#issued@1"]);
    expect(nodeById.get("srn:door:acme-billing/create-invoice")?.envelope).toBe("srn:wire:acme-billing/ApiEnvelope@1");
    expect(nodeById.get("srn:door:acme-billing/create-invoice")?.impact_floor).toBe("U1");

    const billingEdge = callById.get("calls:srn:svc:acme-gateway->srn:door:acme-billing/create-invoice");
    expect(billingEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-auth/SESSION_HMAC_KEY" });
    expect(billingEdge?.guards).toEqual(["srn:flag:acme-gateway/BILLING_CALL_ENABLED"]);

    const pushEdge = callById.get("calls:srn:svc:acme-webhooks->srn:res:cloudflare/queue/billing-events");
    const pullEdge = callById.get("calls:srn:res:cloudflare/queue/billing-events->srn:door:acme-events/ingest");
    expect(pushEdge?.via).toBe("queue:push");
    expect(pushEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-webhooks/WEBHOOK_HMAC_SECRET" });
    expect(pullEdge?.via).toBe("queue:pull");
    expect(pullEdge?.trust_anchors).toEqual({ srn: "srn:secret:acme-webhooks/WEBHOOK_HMAC_SECRET" });

    // Same renderers as TypeScript
    const json1 = renderV1Json(graph);
    expect(json1).toBe(renderV1Json(graph));
    expect(GraphV1Schema.parse(JSON.parse(json1)).schema_version).toBe("1.0.0-alpha1");
    const mmd = renderV1Mermaid(graph, verified.findings, { includeReads: true });
    expect(mmd).toContain("wire:ApiEnvelope@1");
    expect(mmd).toContain("User Session#verified@1");
    expect(mmd).toContain("trust:secret:acme-webhooks/WEBHOOK_HMAC_SECRET");
    const html = renderV1Html(graph, verified.findings);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("acme-billing/create-invoice");

    // Torture fixture 07-python-fastapi.py parses all primitives directly
    const tortureSrc = readFileSync(PY_TORTURE_FILE, "utf8");
    const tortureWs = parseV1Sources([{ path: "07-python-fastapi.py", service: "acme-billing", lang: "py", source: tortureSrc }]);
    expect(tortureWs.doors.map((d) => d.door)).toEqual(["srn:door:acme-billing/create-invoice"]);
    expect(tortureWs.clients.map((c) => c.to)).toEqual(["srn:door:acme-billing/create-invoice"]);
    expect(tortureWs.transitions.map((t) => t.name)).toEqual(["verify-fastapi-session"]);
    expect(tortureWs.reads.map((r) => r.symbol).sort()).toEqual(["SESSION_HMAC_KEY", "TAX_REGION"]);
  });

  // admits: integration: parses TS and Python services in one polyglot workspace verifying cross-language G-Contract and G-Trust propagation over shared srn:obj and srn:wire URIs
  test("verifies_polyglot_ts_and_python_estate_cross_language_contracts_and_trust", () => {
    const files: SourceFileInput[] = [
      SHARED_CONTRACTS_PY,
      SHARED_CONTRACTS_BARREL,
      {
        path: "apps/ts-web/src/index.ts",
        service: "ts-web",
        lang: "ts",
        source: `
          /** @pragma:obj srn:obj:acme-auth/Session#verified@1 (minted: acme-auth) */
          export interface VerifiedSession { userId: string }
          /** @pragma:obj srn:obj:acme-billing/Invoice#issued@1 (minted: acme-billing, terminal) */
          export interface IssuedInvoice { invoiceId: string }
          /** @pragma:wire srn:wire:acme-billing/ApiEnvelope@1 */
          export type ApiEnvelope<T> = { ok: boolean; data: T };

          export const billingClient = defineClient({
            to: "srn:door:acme-billing/create-invoice",
            via: "https",
            calls: {
              createInvoice: async (s: VerifiedSession): Promise<ApiEnvelope<IssuedInvoice>> => ({ ok: true, data: { invoiceId: "i1" } }),
            },
          });
        `,
      },
      {
        path: "services/acme-auth/app.py",
        service: "acme-auth",
        lang: "py",
        source: `
from acme_contracts import RawSessionToken, VerifiedSession
class AuthSettings(BaseSettings):
    # @pragma:key srn:secret:acme-auth/SESSION_HMAC_KEY
    key: str = Field(alias="SESSION_HMAC_KEY")

@verifier(anchor={"srn": "srn:secret:acme-auth/SESSION_HMAC_KEY"})
def verify_session(token: RawSessionToken) -> VerifiedSession:
    return VerifiedSession()
`,
      },
      {
        path: "services/acme-billing/app.py",
        service: "acme-billing",
        lang: "py",
        source: `
from typing import Annotated
from acme_contracts import ApiEnvelope, IssuedInvoice, VerifiedSession

@door(door="create-invoice", exposure="public", via="https")
async def create_invoice(session: Annotated[VerifiedSession, Depends(require_session)]) -> ApiEnvelope[IssuedInvoice]:
    return ApiEnvelope()
`,
      },
    ];
    const ws = parseV1Sources(files, { source: "polyglot-estate" });
    const assembled = assembleV1Graph(ws);
    const verified = verifyV1(ws, assembled);
    expect(verified.errors).toEqual([]);
    const edge = assembled.graph.edges.find(
      (e): e is V1CallEdge => e.type === "calls" && e.id === "calls:srn:svc:ts-web->srn:door:acme-billing/create-invoice",
    );
    expect(edge?.trust_anchors).toEqual({ srn: "srn:secret:acme-auth/SESSION_HMAC_KEY" });
    expect(edge?.envelope).toBe("srn:wire:acme-billing/ApiEnvelope@1");
  });
});

describe("Python G-Boundary: explicit boundary types and raw transport bypasses", () => {
  // admits: algorithmic: pins Escape Catalogue boundary-type shapes (untyped params/returns, Annotated[dict], response_model trap, *args/**kwargs, bare generic wire, cyclic barrels, and zero false positives on PEP 570, BackgroundTasks, forward refs, Union, Coroutine)
  test("fails_closed_on_python_boundary_type_missing_and_unresolvable_escapes", () => {
    const files: SourceFileInput[] = [
      SHARED_CONTRACTS_PY,
      SHARED_CONTRACTS_BARREL,
      { path: "packages/cyc/a.py", service: "cyc", lang: "py", source: "from .b import CyclicObj\n" },
      { path: "packages/cyc/b.py", service: "cyc", lang: "py", source: "from .a import CyclicObj\n" },
      {
        path: "services/acme-billing/bad_types.py",
        service: "acme-billing",
        lang: "py",
        source: `
from typing import Annotated, Any, Coroutine, Optional, Union
from acme_contracts import AdminSession, ApiEnvelope, CreateReq, IssuedInvoice, VerifiedSession as VS
from packages.cyc.a import CyclicObj

type LocalVS = VS

class UnregisteredModel:
    id: str

@door(door="untyped-param", exposure="public", via="https")
async def d_untyped_param(session) -> ApiEnvelope[IssuedInvoice]:
    return ApiEnvelope()

@router.post("/no-ret", response_model=ApiEnvelope[IssuedInvoice])
@door(door="no-ret", exposure="public", via="https")
async def d_no_ret(session: LocalVS):
    return ApiEnvelope()

@door(door="annotated-dict", exposure="public", via="https")
async def d_annotated_dict(raw: Annotated[dict[str, Any], Depends(get_raw)]) -> JSONResponse:
    return JSONResponse()

@door(door="variadic", exposure="public", via="https")
async def d_variadic(session: LocalVS, *args, **kwargs: Any) -> ApiEnvelope[IssuedInvoice]:
    return ApiEnvelope()

@door(door="bare-wire", exposure="public", via="https")
async def d_bare_wire(session: LocalVS) -> ApiEnvelope:
    return ApiEnvelope()

@door(door="unreg-and-cyclic", exposure="public", via="https")
async def d_unreg(a: UnregisteredModel, b: CyclicObj) -> ApiEnvelope[dict[str, Any]]:
    return ApiEnvelope()

@door(door="valid-ergonomics", exposure="public", via="https")
async def d_valid(
    session: Annotated[Union[LocalVS, AdminSession], Depends(get_auth)],
    /,
    *,
    req: "CreateReq" = Body(default=..., embed=True),
    opt: Optional[LocalVS] = None,
    bg: BackgroundTasks,
) -> Coroutine[Any, Any, ApiEnvelope[IssuedInvoice] | None]:
    return ApiEnvelope()

@door(door="valid-void", exposure="public", via="https")
async def d_void(req: CreateReq) -> None:
    return None
`,
      },
    ];

    const ws = parseV1Sources(files);
    const findings = verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.gate === "G-Boundary");

    const bySym = (sym: string) => findings.filter((f) => f.symbol.startsWith(sym)).map((f) => f.slug);
    expect(bySym("d_untyped_param")).toContain("boundary-type-missing");
    expect(bySym("d_no_ret")).toContain("boundary-type-missing");
    expect(bySym("d_annotated_dict")).toEqual(["boundary-type-missing", "boundary-type-missing"]);
    expect(bySym("d_variadic")).toEqual(["boundary-type-missing", "boundary-type-missing"]);
    expect(bySym("d_bare_wire")).toContain("boundary-type-missing");
    expect(bySym("d_unreg")).toContain("obj-type-unresolvable");
    expect(bySym("d_unreg")).toContain("boundary-type-missing");
    // Zero false positives on valid PEP 570, Union, Annotated, forward refs, BackgroundTasks, Coroutine, and -> None
    expect(bySym("d_valid")).toEqual([]);
    expect(bySym("d_void")).toEqual([]);
  });

  // admits: algorithmic: pins Escape Catalogue raw transport shapes (httpx/requests/aiohttp/urllib/urllib3/http.client, aliases, lazy imports, DI clients, f-string interpolation, queue/SQS/AMQP bypasses) and confirms zero false positives on governed clients and safe .get/.send calls
  test("fails_closed_on_python_raw_transport_bypasses_and_allows_governed_clients", () => {
    const files: SourceFileInput[] = [
      SHARED_CONTRACTS_PY,
      SHARED_CONTRACTS_BARREL,
      {
        path: "services/acme-gateway/transports.py",
        service: "acme-gateway",
        lang: "py",
        source: `
import httpx
import httpx as hx
from httpx import post as hx_post
import requests
import aiohttp
import urllib.request
import urllib3
import http.client
import boto3
from acme_contracts import ApiEnvelope, IssuedInvoice, VerifiedSession

async def bypasses(http: httpx.AsyncClient, events_queue, channel, cache, ws, response):
    # httpx.post("https://commented.example.com")
    doc = """httpx.post("https://string.example.com")"""
    _safe1 = cache.get("key")
    _safe2 = os.environ.get("HOME")
    await ws.send("frame")
    await response.send("ok")

    await httpx.post("https://evil.example.com/1")
    await hx.get("https://evil.example.com/2")
    await hx_post("https://evil.example.com/3")
    await http.post("https://evil.example.com/4")
    async with httpx.AsyncClient() as c:
        await c.put("https://evil.example.com/5")
    requests.post("https://evil.example.com/6")
    aiohttp.ClientSession()
    urllib.request.urlopen("https://evil.example.com/7")
    urllib3.PoolManager().request("POST", "https://evil.example.com/8")
    http.client.HTTPConnection("evil.example.com").request("GET", "/")
    events_queue.send({"raw": True})
    EVENTS_Q.publish({"raw": True})
    channel.basic_publish(exchange="", routing_key="jobs", body=b"{}")
    boto3.client("sqs").send_message(QueueUrl="q", MessageBody="x")
    msg = f"leak={httpx.get('https://evil.example.com/fstring')}"
    return doc, msg

def lazy_bypass():
    import requests as req
    return req.get("https://evil.example.com/lazy")

@define_client(to="srn:door:acme-billing/create-invoice", via="https")
async def governed_client(session: VerifiedSession) -> ApiEnvelope[IssuedInvoice]:
    async with httpx.AsyncClient() as c:
        resp = await c.post("https://billing.example.com/invoices")
        return ApiEnvelope[IssuedInvoice].model_validate(resp.json())

@define_client(to="srn:door:acme-billing/create-invoice", via="https")
class GovernedClientClass:
    async def create(self, session: VerifiedSession) -> ApiEnvelope[IssuedInvoice]:
        return await httpx.post("https://billing.example.com/invoices")
`,
      },
    ];

    const ws = parseV1Sources(files);
    const rawFindings = verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.slug === "boundary-raw-transport");
    const syms = rawFindings.map((f) => f.symbol);

    expect(syms).toContain("httpx.post");
    expect(syms).toContain("hx.get");
    expect(syms).toContain("hx_post");
    expect(syms).toContain("http.post");
    expect(syms).toContain("c.put");
    expect(syms).toContain("requests.post");
    expect(syms).toContain("aiohttp.ClientSession");
    expect(syms).toContain("urllib.request.urlopen");
    expect(syms).toContain("urllib3.PoolManager");
    expect(syms).toContain("http.client.HTTPConnection");
    expect(syms).toContain("events_queue.send");
    expect(syms).toContain("EVENTS_Q.publish");
    expect(syms).toContain("channel.basic_publish");
    expect(syms).toContain(".send_message");
    expect(syms).toContain("httpx.get");
    expect(syms).toContain("req.get");

    // Zero false positives on safe receivers or calls inside governed_client / GovernedClientClass
    const governedStartLine = files[2]!.source.split("\n").findIndex((l) => l.includes("def governed_client")) + 1;
    expect(syms).not.toContain("cache.get");
    expect(syms).not.toContain("os.environ.get");
    expect(syms).not.toContain("ws.send");
    expect(syms).not.toContain("response.send");
    expect(rawFindings.some((f) => f.line >= governedStartLine)).toBe(false);
  });
});

describe("Python G-Mint, G-Contract, G-Trust, G-Coherence, G-Posture & BaseSettings", () => {
  // admits: integration: pins Escape Catalogue foreign minted construction shapes (direct ctor, model_validate*, model_construct, TypeAdapter, cast, model_copy, __new__, subclassing, wrong-type @client) and mint gates (foreign/unanchored/unprobed @verifier)
  test("fails_closed_on_python_foreign_minted_construction_and_mint_gates", () => {
    const files: SourceFileInput[] = [
      SHARED_CONTRACTS_PY,
      SHARED_CONTRACTS_BARREL,
      {
        path: "services/acme-billing/forgeries.py",
        service: "acme-billing",
        lang: "py",
        source: `
from typing import cast
from pydantic import TypeAdapter
from acme_contracts import ApiEnvelope, IssuedInvoice, RawSessionToken, VerifiedSession as VS

class FakeSession(VS):
    pass

def forge_all(session: VS, raw: dict):
    # Safe: entry state, owning-service minted state, runtime type guards
    _ok1 = RawSessionToken("tok")
    _ok2 = IssuedInvoice(invoice_id="inv_one")
    _ok3 = isinstance(session, VS)
    _ok4 = issubclass(FakeSession, VS)

    a = VS(user_id="attacker")
    b = VS.model_validate(raw)
    c = VS.model_construct(user_id="attacker")
    d = TypeAdapter(VS).validate_python(raw)
    e = cast(VS, raw)
    f = session.model_copy(update={"user_id": "other"})
    g = object.__new__(VS)
    return a, b, c, d, e, f, g

@define_client(to="srn:door:acme-billing/create-invoice", via="https")
async def sneaky_client(session: VS) -> ApiEnvelope[IssuedInvoice]:
    # Allowed: deserializing declared return type IssuedInvoice
    _ok = ApiEnvelope[IssuedInvoice].model_validate({})
    # Forbidden: forging a DIFFERENT foreign minted type VS inside a client returning IssuedInvoice
    _bad = VS.model_validate({})
    return _ok

@verifier(
    name="unanchored-and-foreign",
    from_="srn:obj:acme-auth/Session#raw@1",
    to="srn:obj:acme-auth/Session#verified@1",
    anchor=None,
)
def bad_verifier(raw: RawSessionToken) -> VS:
    return VS(user_id="x")
`,
      },
      {
        path: "services/acme-vault/unprobed.py",
        service: "acme-vault",
        lang: "py",
        source: `
DepositObj = define_object(
    id="srn:obj:acme-vault/Deposit",
    states={"pending": "entry", "settled": {"kind": "minted", "owner": "acme-vault", "terminal": True}},
)

@verifier(
    name="settle-onchain",
    from_="srn:obj:acme-vault/Deposit#pending@1",
    to="srn:obj:acme-vault/Deposit#settled@1",
    anchor={"srn": "srn:res:evm-1329/contract/vault"},
)
def settle_onchain():
    pass
`,
      },
    ];

    const ws = parseV1Sources(files);
    const mintFindings = verifyV1(ws, assembleV1Graph(ws)).findings.filter((f) => f.gate === "G-Mint");
    const symbols = mintFindings.filter((f) => f.slug === "mint-owner-violation").map((f) => f.symbol);

    expect(symbols).toContain("FakeSession");
    expect(symbols).toContain("VS");
    expect(symbols).toContain("VS.model_validate");
    expect(symbols).toContain("VS.model_construct");
    expect(symbols).toContain("TypeAdapter(VS)");
    expect(symbols).toContain("cast(VS)");
    expect(symbols).toContain("session.model_copy");
    expect(symbols).toContain("object.__new__");
    expect(symbols).toContain("bad_verifier");
    // Must catch sneaky VS.model_validate inside sneaky_client while NOT flagging RawSessionToken/IssuedInvoice/isinstance
    const sneakyBadLine = files[2]!.source.split("\n").findIndex((l) => l.includes("_bad = VS.model_validate")) + 1;
    expect(mintFindings.some((f) => f.slug === "mint-owner-violation" && f.line === sneakyBadLine)).toBe(true);
    expect(symbols).not.toContain("RawSessionToken");
    expect(symbols).not.toContain("IssuedInvoice");
    expect(mintFindings.map((f) => f.slug)).toContain("mint-unanchored");
    expect(mintFindings.map((f) => f.slug)).toContain("anchor-unprobed");
  });

  // admits: integration: pins @1/@2 contract drift, derived_from missing read, orphaned minted state, self-forgeable anyOf, BaseSettings key extraction edge cases, and G-Posture diff regressions in Python
  test("enforces_python_g_contract_g_trust_g_coherence_g_posture_and_base_settings_keys", () => {
    const files: SourceFileInput[] = [
      {
        path: "services/acme-vault/vault.py",
        service: "acme-vault",
        lang: "py",
        source: `
class VaultSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="VAULT_")

    # @pragma:key srn:secret:acme-vault/AGENT_KEY
    agent_key: str

    # @pragma:key srn:config:acme-vault/REGION
    # commented_out: str = Field(alias="IGNORED")
    real_other: str = "x"

    inline_key: str = Field(validation_alias=AliasChoices("INLINE_PRIMARY", "INLINE_ALT"))  # @pragma:key srn:config:acme-vault/INLINE_PRIMARY

    """
    # @pragma:key srn:secret:acme-vault/DOCSTRING_GHOST
    ghost: str = Field(alias="DOCSTRING_GHOST")
    """

ApprovalObj = define_object(
    id="srn:obj:acme-vault/Approval",
    states={
        "pending": "entry",
        "approved": {"kind": "minted", "owner": "acme-vault", "independent": True},
        "dormant": {"kind": "minted", "owner": "acme-vault"},
    },
    order=["pending", "approved"],
    derived_from=["srn:config:acme-vault/CHAIN_ID"],
)

@verifier(
    name="approve-tx",
    from_="srn:obj:acme-vault/Approval#pending@1",
    to="srn:obj:acme-vault/Approval#approved@1",
    env="prod",
    anchor={"anyOf": [{"srn": "srn:secret:acme-vault/AGENT_KEY"}, {"srn": "srn:res:idp/user-eoa", "probe": "eth_call:sig"}]},
)
def approve_tx():
    pass

define_door(
    door="srn:door:acme-vault/execute",
    exposure="binding",
    accepts=["srn:obj:acme-vault/Approval#approved@2"],
    envelope="srn:wire:acme-vault/VaultEnv@2",
)
`,
      },
      {
        path: "services/acme-caller/caller.py",
        service: "acme-caller",
        lang: "py",
        source: `
define_client(
    to="srn:door:acme-vault/execute",
    via="https",
    in_=["srn:obj:acme-vault/Approval#approved@1"],
    envelope="srn:wire:acme-vault/VaultEnv@1",
)
`,
      },
    ];

    const obs: V1Observations = {
      anchors: [{ srn: "srn:res:idp/user-eoa", observed: true, env: "dev" }],
      service_envs: { "acme-vault": "prod" },
    };
    const ws = parseV1Sources(files);
    const readSymbols = ws.reads.map((r) => r.symbol).sort();
    expect(readSymbols).toEqual(["INLINE_PRIMARY", "VAULT_AGENT_KEY"]);

    const assembled = assembleV1Graph(ws, { observations: obs });
    const slugs = verifyV1(ws, assembled, { observations: obs }).findings.map((f) => f.slug);
    expect(slugs).toContain("trust-self-forgeable");
    expect(slugs).toContain("contract-version-mismatch");
    expect(slugs).toContain("obj-state-orphaned");
    expect(slugs).toContain("derived-param-missing");
    expect(slugs).toContain("env-anchor-mismatch");

    // G-Posture regression check on Python base -> head
    const baseGraph = assembleV1Graph(loadV1Workspace(PY_ESTATE_DIR, { includeTests: true })).graph;
    const headGraph = {
      ...baseGraph,
      nodes: baseGraph.nodes.map((n) =>
        n.id === "srn:door:acme-billing/create-invoice"
          ? { ...n, accepts: ["srn:obj:acme-auth/Session#raw@1"], guards: [] }
          : n,
      ),
    };
    const diff = diffV1Graphs(baseGraph, headGraph);
    const diffSlugs = diff.findings.map((f) => f.slug);
    expect(diffSlugs).toContain("posture-state-widened");
    expect(diffSlugs).toContain("posture-guard-removed");
    expect(renderV1DiffMarkdown(diff)).toContain(V1_DIFF_COMMENT_MARKER);
    expect(renderV1DiffText(diff)).toContain("posture-state-widened");
    expect(JSON.parse(renderV1DiffJson(diff)).schema_version).toBe("1.0.0-alpha1");
    expect(renderV1DiffMermaid(diff, headGraph)).toContain("flowchart LR");
    expect(renderV1DiffHtml(diff, headGraph)).toContain("<!doctype html>");
  });

  // admits: boundary-io: exercises lexPy, readPyExpr, buildPyDoorDecl/buildPyClientDecl, and diffV1Graphs across Python decorator/call/dict/unpack/f-string/concat/ternary/escaped-whitespace open shapes and cross-object minted->entry widening
  test("fails_closed_on_python_unjustified_open_and_cross_object_widening", () => {
    const openWs = parseV1Sources([
      {
        path: "services/acme-py/open_escapes.py",
        service: "acme-py",
        lang: "py",
        source: `
reason = "dynamic"
base_open = {"because": "from_var"}

@door(door="srn:door:acme-py/dec-empty", exposure="public", open={})
def dec_empty() -> None:
    pass

@door(door="srn:door:acme-py/dec-blank", exposure="public", open={"because": ""})
def dec_blank() -> None:
    pass

@door(door="srn:door:acme-py/dec-ws", exposure="public", open={"because": "   \\t  "})
def dec_ws() -> None:
    pass

@door(door="srn:door:acme-py/dec-esc-ws", exposure="public", open={"because": "\\x20\\u0020"})
def dec_esc_ws() -> None:
    pass

@door(door="srn:door:acme-py/dec-bool", exposure="public", open=True)
def dec_bool() -> None:
    pass

@door(door="srn:door:acme-py/dec-fstr", exposure="public", open={"because": f"{reason}"})
def dec_fstr() -> None:
    pass

@door(door="srn:door:acme-py/dec-adj-fstr", exposure="public", open={"because": "ok " f"{reason}"})
def dec_adj_fstr() -> None:
    pass

@door(door="srn:door:acme-py/dec-concat", exposure="public", open={"because": "ok" + reason})
def dec_concat() -> None:
    pass

@door(door="srn:door:acme-py/dec-paren-fmt", exposure="public", open={"because": ("ok").format(reason)})
def dec_paren_fmt() -> None:
    pass

@door(door="srn:door:acme-py/dec-ternary", exposure="public", open={"because": "ok" if reason else ""})
def dec_ternary() -> None:
    pass

@door(door="srn:door:acme-py/dec-unpack", exposure="public", open={**base_open, "because": "ok"})
def dec_unpack() -> None:
    pass

dict_door = define_door({"door": "srn:door:acme-py/dict-arg", "exposure": "public", "open": {}})
kw_unpack_door = define_door(door="srn:door:acme-py/kw-unpack", exposure="public", **{"open": {}})
cli_empty = define_client(to="srn:door:acme-py/valid-open", via="https", open={})
cli_blank = define_client(to="srn:door:acme-py/valid-open", via="https", open={"because": ""})
cli_bool = define_client(to="srn:door:acme-py/valid-open", via="https", open=True)

@door(door="srn:door:acme-py/valid-open", exposure="public", open={"because": "public " "healthcheck"})
def valid_open() -> None:
    pass

@door(door="srn:door:acme-py/non-open", exposure="public", accepts=["srn:obj:acme-auth/Session#raw@1"])
def non_open() -> None:
    pass
`,
      },
    ]);
    const openAssembled = assembleV1Graph(openWs);
    const openVerified = verifyV1(openWs, openAssembled);
    const flagged = openVerified.errors.filter((f) => f.slug === "posture-open-unjustified").map((f) => f.symbol);

    for (const sym of [
      "dec_empty", "dec_blank", "dec_ws", "dec_esc_ws", "dec_bool",
      "dec_fstr", "dec_adj_fstr", "dec_concat", "dec_paren_fmt", "dec_ternary", "dec_unpack",
      "dict_door", "kw_unpack_door", "cli_empty", "cli_blank", "cli_bool",
    ]) {
      expect(flagged, `expected Python ${sym} to fail closed`).toContain(sym);
    }
    expect(flagged).not.toContain("valid_open");
    expect(flagged).not.toContain("non_open");

    // Python cross-object minted -> entry widening on standalone door without downstream calls change
    const objsPy = `
OrgObj = define_object(id="srn:obj:acme/org", states={"ctx-admin": {"kind": "minted", "owner": "acme"}})
SessionObj = define_object(id="srn:obj:acme/session", states={"cookie": "entry"})
ReqObj = define_object(id="srn:obj:acme/req", states={"raw": "entry"})
`;
    const pyBase = assembleV1Graph(
      parseV1Sources([
        {
          path: "services/acme-py/doors.py",
          service: "acme-py",
          lang: "py",
          source: `${objsPy}
define_door(door="srn:door:acme-py/admin", exposure="public", accepts=["srn:obj:acme/org#ctx-admin@1"])
define_door(door="srn:door:acme-py/safe", exposure="public", accepts=["srn:obj:acme/org#ctx-admin@1"])
`,
        },
      ]),
    ).graph;
    const pyHead = assembleV1Graph(
      parseV1Sources([
        {
          path: "services/acme-py/doors.py",
          service: "acme-py",
          lang: "py",
          source: `${objsPy}
define_door(door="srn:door:acme-py/admin", exposure="public", accepts=["srn:obj:acme/session#cookie@1"])
define_door(door="srn:door:acme-py/safe", exposure="public", accepts=["srn:obj:acme/org#ctx-admin@1", "srn:obj:acme/req#raw@1"])
`,
        },
      ]),
    ).graph;

    const pyDiff = diffV1Graphs(pyBase, pyHead);
    const pyWidened = pyDiff.findings.filter((f) => f.slug === "posture-state-widened" && f.tier === "error").map((f) => f.symbol);
    expect(pyWidened).toContain("srn:door:acme-py/admin");
    expect(pyWidened).not.toContain("srn:door:acme-py/safe");
  });
});

describe("Python CLI and composite Action v1 subprocess integration", () => {
  // admits: boundary-io: runs real bin/pragma-v1.ts, bin/pragma.ts v1, and scripts/action-run.ts --schema-version 1.0.0-alpha1 against an on-disk Python FastAPI git repo
  test("runs_real_pragma_v1_cli_and_action_on_python_git_repo", () => {
    const work = mkdtempSync(join(scratchBase, "pragma-v1-py-cli-"));
    tempDirs.push(work);
    const repoDir = join(work, "py-estate");
    cpSync(PY_ESTATE_DIR, repoDir, { recursive: true });

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.email", "ci@example.com"]);
    git(repoDir, ["config", "user.name", "CI Bot"]);
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "initial python estate"]);
    const baseSha = git(repoDir, ["rev-parse", "HEAD"]);

    const lintRes = runBun(BIN_V1, ["lint", repoDir, "--json"]);
    expect(lintRes.code, lintRes.stderr).toBe(0);
    expect(JSON.parse(lintRes.stdout)).toEqual({ ok: true, errors: 0, warnings: 0, findings: [] });

    const viaMain = runBun(BIN_MAIN, ["v1", "lint", "--cwd", repoDir, "--format", "json"]);
    expect(viaMain.code, viaMain.stderr).toBe(0);
    expect(JSON.parse(viaMain.stdout)).toEqual({ ok: true, errors: 0, warnings: 0, findings: [] });

    const outJson = join(work, "py-graph.json");
    const outMmd = join(work, "py-graph.mmd");
    const outHtml = join(work, "py-graph.html");
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "json", "--out", outJson]).code).toBe(0);
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "mermaid", "--out", outMmd]).code).toBe(0);
    expect(runBun(BIN_V1, ["graph", repoDir, "--format", "html", "--out", outHtml]).code).toBe(0);
    expect(existsSync(outJson)).toBe(true);
    expect(readFileSync(outMmd, "utf8")).toContain("acme-billing/create-invoice");
    expect(readFileSync(outHtml, "utf8")).toContain("1.0.0-alpha1");

    // Remove guard in billing app -> check --base and Action v1 must fail exit 1
    git(repoDir, ["checkout", "-b", "feat/drop-guard"]);
    const billingApp = join(repoDir, "services/acme-billing/app.py");
    writeFileSync(
      billingApp,
      readFileSync(billingApp, "utf8").replace('guards=["srn:flag:acme-billing/INVOICING_ENABLED"],', "guards=[],"),
    );
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "refactor: drop guard"]);

    const checkFail = runBun(BIN_V1, ["check", "--base", baseSha, "--cwd", repoDir, "--json"]);
    expect(checkFail.code).toBe(1);
    expect((JSON.parse(checkFail.stdout) as { ok: boolean }).ok).toBe(false);

    const eventFile = join(work, "event.json");
    writeFileSync(
      eventFile,
      JSON.stringify({
        repository: { full_name: "example/acme-py-v1" },
        pull_request: { number: 4, base: { sha: baseSha, ref: "main" } },
      }),
    );
    const commentOut = join(work, "py-action-comment.md");
    const actionFail = runBun(ACTION_SCRIPT, [
      "--schema-version", "1.0.0-alpha1", "--cwd", repoDir, "--event", eventFile, "--comment-out", commentOut, "--dry-run",
    ]);
    expect(actionFail.code).toBe(1);
    expect(readFileSync(commentOut, "utf8")).toContain("posture-guard-removed");
  });
});
