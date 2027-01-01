/** Reads one `pragma.ts`, and HAL hydrators from ordinary source files. */

import type { EstateSpec, HalCandidateSpec, HalHydratorSpec, PropertyPackSpec, ZoneSpec } from "../../contracts/v2/descriptors";
import { findPrimitiveCalls, type PrimitiveCallSite } from "../parse/expr-eval";
import { lexTs, lineCommentsOf, type LexTok } from "../parse/lex";
import { lexPy } from "../parse/py-lex";
import type { AllowComment, ParsedEstate, ParsedHydrator, ParsedPack, ParsedZone, PragmaFile, Ref } from "./ir";
import { dirName } from "./paths";
import { readArchetype, readTenant, readZoneArchetype } from "./read-archetype";
import { readObject, readService } from "./read-service";
import { defined, DescriptorReader, type FieldsOf } from "./reader";

const DEFINE_CALLS: ReadonlySet<string> = new Set([
  "defineEstate", "definePropertyPack", "defineArchetype", "defineZoneArchetype", "defineTenant", "defineObject",
  "defineService", "defineZone", "defineHalHydrator", "defineDoor", "defineClient", "defineKey", "defineDurableObject",
]);

const ESTATE: FieldsOf<EstateSpec> = { name: true, packs: true, tenants: true, archetypes: true, zoneArchetypes: true };
const PACK: FieldsOf<PropertyPackSpec> = { name: true, archetypes: true, zoneArchetypes: true, tenants: true };
const ZONE: FieldsOf<ZoneSpec> = { name: true, archetype: true, mayEmit: true };
const HYDRATOR: FieldsOf<HalHydratorSpec> = { name: true, candidates: true };
const CANDIDATE: FieldsOf<HalCandidateSpec> = { rel: true, door: true, requiredGuards: true };

const ALLOW_RE = /(?:^|\s)\/\/\s*@pragma-allow\s+([a-z0-9-]+)\s*:\s*(\S.*)$/;
const PY_ALLOW_RE = /^#\s*@pragma-allow\s+([a-z0-9-]+)\s*:\s*(\S.*)$/;

/**
 * `// @pragma-allow <slug>: <reason>` comments, and `# @pragma-allow <slug>: <reason>` in `.py`
 * files. One without a reason does not count; a marker inside a string is not a comment.
 */
export function readAllows(source: string, file: string): AllowComment[] {
  if (!source.includes("@pragma-allow")) return [];
  if (file.endsWith(".py")) {
    const lex = lexPy(source);
    if (!lex) return [];
    const lines = new Map([...lex.comments, ...lex.inlineComments]);
    return [...lines].sort((a, b) => a[0] - b[0]).flatMap(([line, text]) => {
      const m = PY_ALLOW_RE.exec(text.trim());
      return m ? [{ slug: m[1]!, reason: m[2]!.trim(), file, line }] : [];
    });
  }
  // A file that cannot be read keeps its comments, so the finding that says so can still carry one.
  const comments = lineCommentsOf(source, file) ?? new Map(source.split("\n").map((text, i) => [i + 1, text] as const));
  return [...comments].flatMap(([line, text]) => {
    const m = ALLOW_RE.exec(text.trimEnd());
    return m ? [{ slug: m[1]!, reason: m[2]!.trim(), file, line }] : [];
  });
}

function readHydrator(r: DescriptorReader, call: PrimitiveCallSite): ParsedHydrator {
  const symbol = call.symbol || "hydrator";
  const h = r.fields<HalHydratorSpec>(call.args[0], symbol, call.line, HYDRATOR);
  h.need("candidates", h.raw("candidates"), undefined);
  return {
    name: h.need("name", h.str("name"), symbol), file: r.file, line: call.line,
    candidates: r.items(h.raw("candidates"), symbol).map((e) => {
      const c = r.fields<HalCandidateSpec>(e, symbol, e.line, CANDIDATE);
      return {
        rel: c.need("rel", c.str("rel"), ""), door: c.need("door", c.str("door"), ""),
        requiredGuards: c.need("requiredGuards", c.strs("requiredGuards"), []), line: e.line,
      };
    }),
  };
}

export function readHydrators(toks: readonly LexTok[], file: string): { hydrators: ParsedHydrator[]; reader: DescriptorReader } {
  const reader = new DescriptorReader(file, new Map());
  const calls = findPrimitiveCalls(toks, new Set(["defineHalHydrator"]));
  return { hydrators: calls.map((c) => readHydrator(reader, c)), reader };
}

function readZone(r: DescriptorReader, call: PrimitiveCallSite, dir: string): ParsedZone {
  const symbol = call.symbol || "zone";
  const z = r.fields<ZoneSpec>(call.args[0], symbol, call.line, ZONE);
  const archetype = z.raw("archetype");
  z.need("archetype", archetype, undefined);
  return {
    name: z.need("name", z.str("name"), dir || "root"), dir, file: r.file, line: call.line,
    archetypeRef: archetype ? r.ref(archetype, symbol) : null,
    ...defined({ mayEmit: z.strs("mayEmit") }),
  };
}

function readEstate(r: DescriptorReader, call: PrimitiveCallSite): ParsedEstate {
  const e = r.fields<EstateSpec>(call.args[0], "estate", call.line, ESTATE);
  const packRefs = r.items(e.raw("packs"), "estate").map((x) => r.ref(x, "estate")).filter((x): x is Ref => x !== null);
  return { name: e.need("name", e.str("name"), "estate"), packRefs, file: r.file, line: call.line };
}

function readPack(r: DescriptorReader, call: PrimitiveCallSite): ParsedPack {
  const symbol = call.symbol || "pack";
  const p = r.fields<PropertyPackSpec>(call.args[0], symbol, call.line, PACK);
  return { name: p.need("name", p.str("name"), symbol), symbol, file: r.file, line: call.line };
}

export function readPragmaFile(path: string, source: string): PragmaFile {
  const dir = dirName(path);
  const toks = lexTs(source);
  const calls = toks ? findPrimitiveCalls(toks, DEFINE_CALLS) : [];
  const r = new DescriptorReader(path, new Map(calls.filter((c) => c.symbol).map((c) => [c.symbol, c])));
  if (!toks) r.refuse("pragma.ts", 1, "a string, comment or bracket is never closed");
  const each = <T>(callee: string, read: (c: PrimitiveCallSite) => T): T[] => calls.filter((c) => c.callee === callee).map(read);
  return {
    path, dir,
    estates: each("defineEstate", (c) => readEstate(r, c)),
    archetypes: each("defineArchetype", (c) => readArchetype(r, c)),
    zoneArchetypes: each("defineZoneArchetype", (c) => readZoneArchetype(r, c)),
    tenants: each("defineTenant", (c) => readTenant(r, c)),
    packs: each("definePropertyPack", (c) => readPack(r, c)),
    objects: each("defineObject", (c) => readObject(r, c)),
    services: each("defineService", (c) => readService(r, c, dir)),
    zones: each("defineZone", (c) => readZone(r, c, dir)),
    hydrators: each("defineHalHydrator", (c) => readHydrator(r, c)),
    problems: r.problems,
  };
}
