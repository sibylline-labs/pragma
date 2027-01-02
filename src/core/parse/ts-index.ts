/**
 * Pure static TypeScript type indexer for `WorkspaceTypeIndex`: `@pragma:obj` / `@pragma:wire`
 * tags, `defineObject` / `defineEnvelope` / `defineDoor` constants, and type aliases of a
 * descriptor (`StateOf<typeof Obj, "state">`, `EnvelopeOf<typeof Env, T>`). Zero I/O.
 */

import { parseSrn } from "../../contracts/index";
import { collectConstants, type ConstantDecl } from "./constants";
import { findPrimitiveCalls, objMember } from "./expr-eval";
import { readTypeArgs } from "./fn-sig";
import { lexTs, type LexTok } from "./lex";
import type { FileImport, FileReExport, LocalExportAlias } from "./module-edges";
import { doorSrnOf, srnVal } from "./srn-expr";
import { TokenCursor } from "./static-value";
import { extractJsDocs, extractModuleEdges, parseObjTag, parseWireTag } from "./ts-types";
import type { SourceFileInput, TypeIndexEntry } from "./type-index";

/** A type alias whose SRN is known once its descriptor, often in another file, is resolved. */
export interface DescriptorAlias {
  readonly symbol: string;
  readonly line: number;
  readonly descriptor: string;
  /** Set for `StateOf`; absent for `EnvelopeOf`. */
  readonly state?: string;
  /** The payload of an `EnvelopeOf` alias that has no type parameters of its own. */
  readonly payload?: string;
  readonly generic?: boolean;
}

export interface TsFileTypeTable {
  readonly decls: Map<string, TypeIndexEntry>;
  readonly aliases: readonly DescriptorAlias[];
  readonly types: Map<string, TypeIndexEntry>;
  readonly doors: ReadonlyMap<string, string | null>;
  readonly constants: ReadonlyMap<string, readonly ConstantDecl[]>;
  readonly imports: readonly FileImport[];
  readonly reExports: readonly FileReExport[];
  readonly localExports: readonly LocalExportAlias[];
}

const DECL_KEYWORDS = new Set(["type", "interface", "class"]);
/** After the alias body, these make it part of a larger type that names no single state. */
const TYPE_CONTINUES = new Set(["|", "&", "[", "extends"]);

function readDescriptorAlias(toks: readonly LexTok[], nameAt: number, imports: readonly FileImport[]): DescriptorAlias | null {
  const { value: symbol, line } = toks[nameAt]!;
  const c = new TokenCursor(toks, nameAt + 1);
  const generic = c.isPunct("<");
  if (generic && !c.skipAngles()) return null;
  if (!c.isPunct("=") || !c.isIdent(undefined, 1)) return null;
  c.pos++;
  while (c.isPunct(".", 1) && c.isIdent(undefined, 2)) c.pos += 2;
  const local = c.peek()!.value;
  const helper = imports.find((i) => i.local === local)?.imported ?? local;
  c.pos++;
  const [target, second] = readTypeArgs(c) ?? [];
  if (TYPE_CONTINUES.has(c.peek()?.value ?? "")) return null;
  const descriptor = /^typeof ([\w$.]+)$/.exec(target ?? "")?.[1];
  if (!descriptor) return null;
  if (helper === "EnvelopeOf") return { symbol, line, descriptor, ...(generic ? { generic } : second ? { payload: second } : {}) };
  const state = /^"([^"]+)"$/.exec(second ?? "")?.[1];
  return helper === "StateOf" && state ? { symbol, line, descriptor, state } : null;
}

export function indexTsFile(file: SourceFileInput): TsFileTypeTable {
  const decls = new Map<string, TypeIndexEntry>();
  const aliases: DescriptorAlias[] = [];
  const types = new Map<string, TypeIndexEntry>();
  const doors = new Map<string, string | null>();
  const jsDocs = extractJsDocs(file.source);
  const toks = lexTs(file.source, file.path);
  if (!toks) return { decls, aliases, types, doors, constants: new Map(), imports: [], reExports: [], localExports: [] };
  const edges = extractModuleEdges(toks);

  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "punct") {
      if (t.value === "{" || t.value === "(" || t.value === "[") depth++;
      else if (t.value === "}" || t.value === ")" || t.value === "]") depth--;
      continue;
    }
    if (depth !== 0 || t.kind !== "ident" || !DECL_KEYWORDS.has(t.value)) continue;
    const prev = toks[i - 1];
    if (prev?.kind === "punct" && (prev.value === "." || prev.value === "?.")) continue;
    const nameTok = toks[i + 1];
    if (!nameTok || nameTok.kind !== "ident") continue;

    const declLine = prev?.kind === "ident" && prev.value === "export" ? prev.line : t.line;
    const doc = jsDocs.find((d) => d.endLine >= declLine - 2 && d.endLine < declLine);
    const objTag = doc ? parseObjTag(doc.text) : null;
    if (objTag) {
      decls.set(nameTok.value, {
        kind: "obj", srn: objTag.srn, file: file.path, line: nameTok.line, symbol: nameTok.value,
        ...(objTag.stateKind ? { stateKind: objTag.stateKind } : {}),
        ...(objTag.owner ? { owner: objTag.owner } : {}),
        ...(objTag.independent ? { independent: objTag.independent } : {}),
        ...(objTag.terminal ? { terminal: objTag.terminal } : {}),
      });
      continue;
    }
    const wireSrn = doc ? parseWireTag(doc.text) : null;
    if (wireSrn) {
      decls.set(nameTok.value, { kind: "wire", srn: wireSrn, file: file.path, line: nameTok.line, symbol: nameTok.value });
      continue;
    }
    const alias = t.value === "type" ? readDescriptorAlias(toks, i + 1, edges.imports) : null;
    if (alias) aliases.push(alias);
  }

  for (const call of findPrimitiveCalls(toks, new Set(["defineObject", "defineEnvelope", "defineDoor"]))) {
    if (!call.symbol) continue;
    if (call.callee === "defineDoor") {
      // `door: defineDoor(...)` is an object member, not a name another call can refer to.
      const door = toks[call.startPos - 1]?.value === "=" ? doorSrnOf(objMember(call.args[0], "door"), file.service) : null;
      if (door) doors.set(call.symbol, (doors.get(call.symbol) ?? door) === door && doors.get(call.symbol) !== null ? door : null);
      continue;
    }
    const id = srnVal(objMember(call.args[0], "id"));
    const parsed = id ? parseSrn(id) : null;
    if (!id || !parsed) continue;
    if (call.callee === "defineObject" && parsed.kind === "obj") {
      decls.set(call.symbol, { kind: "obj", srn: id, file: file.path, line: call.line, symbol: call.symbol, owner: parsed.owner });
    } else if (call.callee === "defineEnvelope" && parsed.kind === "wire") {
      decls.set(call.symbol, { kind: "wire", srn: id, file: file.path, line: call.line, symbol: call.symbol, owner: parsed.owner });
    }
  }

  return { decls, aliases, types, doors, constants: collectConstants(toks), ...edges };
}
