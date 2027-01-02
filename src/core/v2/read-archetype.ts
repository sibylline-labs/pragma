/** Static readers for archetypes, zone archetypes and tenants. */

import type {
  ArchetypeAstRules, ArchetypeGraphRules, ArchetypeSpec, CallRules, CustodyRules, CustodyTag, KeyRules,
  MintedArgRule, MoneyDoorRules, OverridePolicy, OwnershipRule, PrecedeRule, SinkRule, TenantSpec, VendorRule, WrapperRule,
  ZoneArchetypeSpec,
} from "../../contracts/v2/descriptors";
import { DST_OBLIGATION_KINDS, type DstEvidenceSpec } from "../../contracts/v2/obligation";
import type { PrimitiveCallSite, StaticExpr } from "../parse/expr-eval";
import type { ParsedArchetype, ParsedTenant, ParsedZoneArchetype } from "./ir";
import { defined, type DescriptorReader, type Fields, type FieldsOf } from "./reader";

export const CUSTODY_TAGS = ["pci", "secret", "cookie", "pii"] as const satisfies readonly CustodyTag[];
export const KEY_CATEGORIES = ["auth", "routing", "domain", "vendor", "pci", "signing"] as const;
export const JURISDICTIONS = ["us", "eu", "global"] as const;

type OwnsRules = Exclude<OwnershipRule, "none">;
type VendorFields = { max?: number; allow?: readonly string[] };

const ARCHETYPE: FieldsOf<Omit<ArchetypeSpec, "name">> = { summary: true, graph: true, ast: true, dst: true, dstEvidence: true, overrides: true };
const GRAPH: FieldsOf<ArchetypeGraphRules> = {
  vendors: true, owns: true, keys: true, mustTerminateOn: true, calls: true, custody: true, moneyDoor: true, handlerMethods: true, ingress: true,
};
const VENDORS: FieldsOf<VendorFields> = { max: true, allow: true };
const OWNS: FieldsOf<OwnsRules> = { maxDomains: true, allowDomains: true, tenant: true, durableObjects: true };
const KEYS: FieldsOf<KeyRules> = { allowCategories: true, forbidPrefixes: true };
const CALLS: FieldsOf<CallRules> = { allowArchetypes: true, forbidArchetypes: true, allowServices: true };
const CUSTODY: FieldsOf<CustodyRules> = { forbidTags: true, allowTags: true };
const MONEY: FieldsOf<MoneyDoorRules> = { requireMandate: true, forbidOpen: true, closedInput: true };
const AST: FieldsOf<ArchetypeAstRules> = {
  forbidImports: true, requireWrapper: true, mustPrecede: true, forbidSinkTags: true, mintedArgs: true,
  astGrepRules: true, purePaths: true, forbidImpureCalls: true,
};
const EVIDENCE: FieldsOf<DstEvidenceSpec> = { negativeMutants: true, projectionModule: true };
const WRAPPER: FieldsOf<WrapperRule> = { memberCall: true, via: true, message: true };
const PRECEDE: FieldsOf<PrecedeRule> = { before: true, target: true, message: true };
const MINTED: FieldsOf<MintedArgRule> = { call: true, brand: true, message: true };
const SINK: FieldsOf<SinkRule> = { fields: true, sinks: true, message: true };
const OVERRIDES: FieldsOf<OverridePolicy> = { mode: true };
const ZONE: FieldsOf<Omit<ZoneArchetypeSpec, "name">> = {
  summary: true, kind: true, mayEmit: true, forbidMinting: true, forbidImports: true, forbidClients: true, dst: true, overrides: true,
};
const TENANT: FieldsOf<Omit<TenantSpec, "name">> = { keyPattern: true, jurisdiction: true, wrapper: true };

function readName(r: DescriptorReader, call: PrimitiveCallSite): string {
  const [first] = call.args;
  if (first?.t === "str" && first.v.trim() !== "") return first.v;
  r.refuse(call.symbol || call.callee, call.line, "the first argument must be a non-empty string literal");
  return call.symbol || "unnamed";
}

function isNone(e: StaticExpr | undefined): boolean {
  return e?.t === "str" && e.v === "none";
}

function readVendors(r: DescriptorReader, g: Fields<ArchetypeGraphRules>, name: string): VendorRule | undefined {
  const raw = g.raw("vendors");
  if (raw === undefined) return undefined;
  if (isNone(raw)) return "none";
  const v = r.fields<VendorFields>(raw, name, raw.line, VENDORS);
  const max = v.num("max");
  const allow = v.strs("allow");
  if ((max === undefined) === (allow === undefined)) {
    r.refuse(name, raw.line, "field 'vendors' must be \"none\", { max } or { allow }");
    return "none";
  }
  return max !== undefined ? { max } : { allow: allow! };
}

function readOwns(r: DescriptorReader, g: Fields<ArchetypeGraphRules>, name: string): OwnershipRule | undefined {
  const raw = g.raw("owns");
  if (raw === undefined) return undefined;
  if (isNone(raw)) return "none";
  const o = r.fields<OwnsRules>(raw, name, raw.line, OWNS);
  return defined({
    maxDomains: o.num("maxDomains"),
    allowDomains: o.strs("allowDomains"),
    tenant: o.oneOf("tenant", ["required", "optional", "forbidden"]),
    durableObjects: o.oneOf("durableObjects", ["owned-only", "forbidden"]),
  });
}

function readGraph(r: DescriptorReader, a: Fields<Omit<ArchetypeSpec, "name">>, name: string): ArchetypeGraphRules | undefined {
  const g = a.nested<ArchetypeGraphRules>("graph", GRAPH);
  if (!g) return undefined;
  const keys = g.nested<KeyRules>("keys", KEYS);
  const calls = g.nested<CallRules>("calls", CALLS);
  const custody = g.nested<CustodyRules>("custody", CUSTODY);
  const money = g.nested<MoneyDoorRules>("moneyDoor", MONEY);
  return defined({
    vendors: readVendors(r, g, name),
    owns: readOwns(r, g, name),
    keys: keys && defined({ allowCategories: keys.manyOf("allowCategories", KEY_CATEGORIES), forbidPrefixes: keys.strs("forbidPrefixes") }),
    mustTerminateOn: g.oneOf("mustTerminateOn", ["queue"]),
    calls: calls && defined({
      allowArchetypes: calls.strs("allowArchetypes"),
      forbidArchetypes: calls.strs("forbidArchetypes"),
      allowServices: calls.strs("allowServices"),
    }),
    custody: custody && defined({ forbidTags: custody.manyOf("forbidTags", CUSTODY_TAGS), allowTags: custody.manyOf("allowTags", CUSTODY_TAGS) }),
    moneyDoor: money && defined({ requireMandate: money.bool("requireMandate"), forbidOpen: money.bool("forbidOpen"), closedInput: money.bool("closedInput") }),
    handlerMethods: g.oneOf("handlerMethods", ["declared"]),
    ingress: g.oneOf("ingress", ["binding-only", "custom-domain-only", "custom-domain-if-public"]),
  });
}

function readAst(r: DescriptorReader, a: Fields<Omit<ArchetypeSpec, "name">>, name: string): ArchetypeAstRules | undefined {
  const ast = a.nested<ArchetypeAstRules>("ast", AST);
  if (!ast) return undefined;
  const rules = <T>(key: keyof ArchetypeAstRules, known: FieldsOf<T>): Fields<T>[] | undefined =>
    ast.raw(key) && r.items(ast.raw(key), name).map((e) => r.fields<T>(e, name, e.line, known));
  const text = <T>(f: Fields<T>, key: Exclude<keyof T, "_tag"> & string): string => f.need(key, f.str(key), "");
  return defined({
    forbidImports: ast.strs("forbidImports"),
    astGrepRules: ast.strs("astGrepRules"),
    purePaths: ast.strs("purePaths"),
    forbidImpureCalls: ast.strs("forbidImpureCalls"),
    requireWrapper: rules<WrapperRule>("requireWrapper", WRAPPER)?.map((f) => ({
      memberCall: text(f, "memberCall"), via: text(f, "via"), message: text(f, "message"),
    })),
    mustPrecede: rules<PrecedeRule>("mustPrecede", PRECEDE)?.map((f) => ({
      before: text(f, "before"), target: text(f, "target"), message: text(f, "message"),
    })),
    mintedArgs: rules<MintedArgRule>("mintedArgs", MINTED)?.map((f) => ({
      call: text(f, "call"), brand: text(f, "brand"), message: text(f, "message"),
    })),
    forbidSinkTags: rules<SinkRule>("forbidSinkTags", SINK)?.map((f) => ({
      fields: f.need("fields", f.strs("fields"), []), sinks: f.need("sinks", f.strs("sinks"), []), message: text(f, "message"),
    })),
  });
}

function readDstEvidence(r: DescriptorReader, a: Fields<Omit<ArchetypeSpec, "name">>, name: string): ArchetypeSpec["dstEvidence"] {
  const raw = a.raw("dstEvidence");
  if (raw === undefined) return undefined;
  const out: Partial<Record<(typeof DST_OBLIGATION_KINDS)[number], DstEvidenceSpec>> = {};
  for (const { key, value } of r.entries(raw, name)) {
    const kind = DST_OBLIGATION_KINDS.find((k) => k === key);
    if (!kind) {
      r.refuse(name, value.line, `dstEvidence key '${key}' must be one of ${DST_OBLIGATION_KINDS.join(", ")}`);
      continue;
    }
    const f = r.fields<DstEvidenceSpec>(value, name, value.line, EVIDENCE);
    out[kind] = defined({ negativeMutants: f.need("negativeMutants", f.strs("negativeMutants"), []), projectionModule: f.str("projectionModule") });
  }
  return out;
}

function readOverrides<T extends { overrides?: OverridePolicy }>(f: Fields<T>): OverridePolicy | undefined {
  const o = f.nested<OverridePolicy>("overrides" as Exclude<keyof T, "_tag"> & string, OVERRIDES);
  return o && { mode: o.need("mode", o.oneOf("mode", ["warn-and-log", "deny"]), "deny") };
}

export function readArchetype(r: DescriptorReader, call: PrimitiveCallSite): ParsedArchetype {
  const name = readName(r, call);
  const a = r.fields<Omit<ArchetypeSpec, "name">>(call.args[1], name, call.line, ARCHETYPE);
  return {
    name, symbol: call.symbol || name, file: r.file, line: call.line,
    summary: a.need("summary", a.str("summary"), ""),
    ...defined({ graph: readGraph(r, a, name), ast: readAst(r, a, name), dst: a.manyOf("dst", DST_OBLIGATION_KINDS), dstEvidence: readDstEvidence(r, a, name), overrides: readOverrides(a) }),
  };
}

export function readZoneArchetype(r: DescriptorReader, call: PrimitiveCallSite): ParsedZoneArchetype {
  const name = readName(r, call);
  const z = r.fields<Omit<ZoneArchetypeSpec, "name">>(call.args[1], name, call.line, ZONE);
  return {
    name, symbol: call.symbol || name, file: r.file, line: call.line,
    summary: z.need("summary", z.str("summary"), ""),
    kind: z.need("kind", z.oneOf("kind", ["liquid", "pci", "isolated"]), "isolated"),
    ...defined({
      mayEmit: z.strs("mayEmit"), forbidMinting: z.bool("forbidMinting"), forbidImports: z.strs("forbidImports"),
      forbidClients: z.bool("forbidClients"), dst: z.manyOf("dst", DST_OBLIGATION_KINDS), overrides: readOverrides(z),
    }),
  };
}

export function readTenant(r: DescriptorReader, call: PrimitiveCallSite): ParsedTenant {
  const name = readName(r, call);
  const t = r.fields<Omit<TenantSpec, "name">>(call.args[1], name, call.line, TENANT);
  return {
    name, symbol: call.symbol || name, file: r.file, line: call.line,
    keyPattern: t.need("keyPattern", t.str("keyPattern"), ""),
    jurisdiction: t.need("jurisdiction", t.oneOf("jurisdiction", JURISDICTIONS), "global"),
    wrapper: t.need("wrapper", t.str("wrapper"), ""),
  };
}
