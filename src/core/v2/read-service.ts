/** Static readers for objects, doors, clients, keys, Durable Objects and services. */

import type {
  AnchorSpec, ClientSpec, DeprecationSpec, DoorSpec, DurableObjectSpec, KeySpec, MandateScopeSpec,
  ObjectSpec, OpenSpec, OwnsSpec, ServiceSpec,
} from "../../contracts/v2/descriptors";
import type { PrimitiveCallSite, StaticExpr } from "../parse/expr-eval";
import type { ParsedClient, ParsedDoor, ParsedDurableObject, ParsedKey, ParsedObject, ParsedService, Ref } from "./ir";
import { CUSTODY_TAGS, JURISDICTIONS, KEY_CATEGORIES } from "./read-archetype";
import { defined, type DescriptorReader, type Fields, type FieldsOf } from "./reader";

const OBJECT: FieldsOf<ObjectSpec> = { id: true, domain: true, states: true, custody: true, privateFields: true };
const DOOR: FieldsOf<DoorSpec> = {
  door: true, entrypoint: true, methods: true, exposure: true, via: true, from: true, accepts: true, returns: true, envelope: true,
  allowedCallers: true, guards: true, open: true, impactFloor: true, money: true, admin: true, deprecated: true, queryObject: true, filterableFields: true,
  sortableFields: true, mandateScope: true, anchor: true,
};
const CLIENT: FieldsOf<ClientSpec> = {
  to: true, via: true, from: true, in: true, out: true, envelope: true, guards: true, open: true, pin: true, entrypoint: true, dynamicHost: true, serviceIdentity: true, paymentRail: true,
  maxRetries: true, amountFrom: true, anchor: true,
};
const KEY: FieldsOf<KeySpec> = { name: true, category: true, custody: true };
const DURABLE: FieldsOf<DurableObjectSpec> = { binding: true, className: true, jurisdiction: true, pci: true };
const OWNS: FieldsOf<OwnsSpec> = { objects: true, durableObjects: true };
const SERVICE: FieldsOf<Omit<ServiceSpec, "name">> = {
  archetype: true, tenant: true, owns: true, keys: true, vendors: true, doors: true, clients: true, isolatedFrom: true, planned: true,
};
const ANCHOR: FieldsOf<AnchorSpec> = { srn: true, probe: true, ttlSeconds: true, onStale: true };
const OPEN: FieldsOf<OpenSpec> = { because: true };
const DEPRECATED: FieldsOf<DeprecationSpec> = { sunsetBefore: true, replacement: true };
const MANDATE: FieldsOf<MandateScopeSpec> = { family: true, predicates: true, directRootOnly: true };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function readAnchor<T extends { anchor?: AnchorSpec }>(f: Fields<T>): AnchorSpec | undefined {
  const a = f.nested<AnchorSpec>("anchor" as Exclude<keyof T, "_tag"> & string, ANCHOR);
  return a && {
    srn: a.need("srn", a.str("srn"), ""),
    probe: a.need("probe", a.str("probe"), ""),
    ...defined({ ttlSeconds: a.num("ttlSeconds"), onStale: a.oneOf("onStale", ["warn", "freeze"]) }),
  };
}

export function readObject(r: DescriptorReader, call: PrimitiveCallSite): ParsedObject {
  const symbol = call.symbol || "object";
  const o = r.fields<ObjectSpec>(call.args[0], symbol, call.line, OBJECT);
  const states: Record<string, "entry" | "minted"> = {};
  for (const { key, value } of r.entries(o.raw("states"), symbol)) {
    if (value.t === "str" && (value.v === "entry" || value.v === "minted")) states[key] = value.v;
    else r.refuse(symbol, value.line, `state '${key}' must be "entry" or "minted"`);
  }
  o.need("states", o.raw("states"), undefined);
  const id = o.need("id", o.str("id"), "");
  return {
    id, symbol: call.symbol || id, file: r.file, line: call.line, states,
    domain: o.need("domain", o.str("domain"), ""),
    ...defined({ custody: o.manyOf("custody", CUSTODY_TAGS), privateFields: o.strs("privateFields") }),
  };
}

function readOpen<T extends { open?: OpenSpec }>(f: Fields<T>): OpenSpec | undefined {
  const o = f.nested<OpenSpec>("open" as Exclude<keyof T, "_tag"> & string, OPEN);
  return o && { because: o.need("because", o.str("because"), "") };
}

function readDeprecated(r: DescriptorReader, d: Fields<DoorSpec>, key: string): DeprecationSpec | undefined {
  const dep = d.nested<DeprecationSpec>("deprecated", DEPRECATED);
  if (!dep) return undefined;
  const sunsetBefore = dep.need("sunsetBefore", dep.str("sunsetBefore"), "");
  if (sunsetBefore && !(ISO_DATE_RE.test(sunsetBefore) && Number.isFinite(Date.parse(sunsetBefore)))) {
    r.refuse(key, dep.raw("sunsetBefore")!.line, "field 'sunsetBefore' must be an ISO date such as 2027-01-31");
  }
  return { sunsetBefore, ...defined({ replacement: dep.str("replacement") }) };
}

function readDoor(r: DescriptorReader, key: string, expr: StaticExpr): ParsedDoor | null {
  const call = r.call(expr, "defineDoor", key);
  if (!call) return null;
  const d = r.fields<DoorSpec>(call.args[0], key, call.line, DOOR);
  const mandate = d.nested<MandateScopeSpec>("mandateScope", MANDATE);
  const query = d.raw("queryObject");
  const queryObject = query && (r.ref(query, key) ?? undefined);
  return {
    key, file: r.file, line: call.line,
    door: d.need("door", d.str("door"), key),
    accepts: d.need("accepts", d.strs("accepts"), []),
    ...defined({
      entrypoint: d.str("entrypoint"),
      methods: d.strs("methods"),
      exposure: d.oneOf("exposure", ["public", "webhook", "binding", "queue", "cron"]),
      via: d.oneOf("via", ["https", "ws"]),
      from: d.str("from"),
      returns: d.strs("returns"),
      envelope: d.str("envelope"),
      allowedCallers: d.strs("allowedCallers"),
      guards: d.strs("guards"),
      open: readOpen(d),
      impactFloor: d.oneOf("impactFloor", ["U0", "U1", "U2", "U3"]),
      money: d.bool("money"),
      admin: d.bool("admin"),
      deprecated: readDeprecated(r, d, key),
      queryObject,
      filterableFields: d.strs("filterableFields"),
      sortableFields: d.strs("sortableFields"),
      mandateScope: mandate && {
        family: mandate.need("family", mandate.str("family"), ""),
        predicates: mandate.need("predicates", mandate.strs("predicates"), []),
        ...defined({ directRootOnly: mandate.bool("directRootOnly") }),
      },
      anchor: readAnchor(d),
    }),
  };
}

function readClient(r: DescriptorReader, key: string, expr: StaticExpr): ParsedClient | null {
  const call = r.call(expr, "defineClient", key);
  if (!call) return null;
  const c = r.fields<ClientSpec>(call.args[0], key, call.line, CLIENT);
  return {
    key, file: r.file, line: call.line,
    to: c.need("to", c.str("to"), ""),
    ...defined({
      via: c.oneOf("via", ["binding", "https", "queue:push", "ws"]),
      from: c.str("from"),
      in: c.strs("in"),
      out: c.strs("out"),
      envelope: c.str("envelope"),
      guards: c.strs("guards"),
      open: readOpen(c),
      pin: c.str("pin"),
      entrypoint: c.str("entrypoint"),
      dynamicHost: c.bool("dynamicHost"),
      serviceIdentity: c.bool("serviceIdentity"),
      paymentRail: c.bool("paymentRail"),
      maxRetries: c.num("maxRetries"),
      amountFrom: c.str("amountFrom"),
      anchor: readAnchor(c),
    }),
  };
}

function readKey(r: DescriptorReader, symbol: string, expr: StaticExpr): ParsedKey | null {
  const call = r.call(expr, "defineKey", symbol);
  if (!call) return null;
  const k = r.fields<KeySpec>(call.args[0], symbol, call.line, KEY);
  return {
    file: r.file, line: call.line,
    name: k.need("name", k.str("name"), ""),
    category: k.need("category", k.oneOf("category", KEY_CATEGORIES), "domain"),
    ...defined({ custody: k.manyOf("custody", CUSTODY_TAGS) }),
  };
}

function readDurable(r: DescriptorReader, symbol: string, expr: StaticExpr): ParsedDurableObject | null {
  const call = r.call(expr, "defineDurableObject", symbol);
  if (!call) return null;
  const d = r.fields<DurableObjectSpec>(call.args[0], symbol, call.line, DURABLE);
  return {
    file: r.file, line: call.line,
    binding: d.need("binding", d.str("binding"), ""),
    className: d.need("className", d.str("className"), ""),
    jurisdiction: d.need("jurisdiction", d.oneOf("jurisdiction", JURISDICTIONS), "global"),
    ...defined({ pci: d.bool("pci") }),
  };
}

const present = <T>(x: T | null): x is T => x !== null;

export function readService(r: DescriptorReader, call: PrimitiveCallSite, dir: string): ParsedService {
  const [first, spec] = call.args;
  const name = first?.t === "str" ? first.v : "";
  if (name.trim() === "") r.refuse("defineService", call.line, "the first argument must be a non-empty string literal");
  const s = r.fields<Omit<ServiceSpec, "name">>(spec, name, call.line, SERVICE);
  const owns = s.nested<OwnsSpec>("owns", OWNS);
  const optionalRef = (e: StaticExpr | undefined): Ref | null => (e ? r.ref(e, name) : null);
  s.need("archetype", s.raw("archetype"), undefined);
  return {
    name, dir, file: r.file, line: call.line,
    archetypeRef: optionalRef(s.raw("archetype")),
    tenantRef: optionalRef(s.raw("tenant")),
    objectRefs: r.items(owns?.raw("objects"), name).map((e) => r.ref(e, name)).filter(present),
    durableObjects: r.items(owns?.raw("durableObjects"), name).map((e) => readDurable(r, name, e)).filter(present),
    keys: r.items(s.raw("keys"), name).map((e) => readKey(r, name, e)).filter(present),
    vendors: s.strs("vendors") ?? [],
    doors: r.entries(s.raw("doors"), name).map((e) => readDoor(r, e.key, e.value)).filter(present),
    clients: r.entries(s.raw("clients"), name).map((e) => readClient(r, e.key, e.value)).filter(present),
    isolatedFrom: s.strs("isolatedFrom") ?? [],
    ...defined({ planned: s.str("planned") }),
  };
}
