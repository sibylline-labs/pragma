/**
 * Pure static detector for foreign `minted` object state construction in Python
 * (`G-Mint` `mint-owner-violation`). Zero I/O, zero `mypy`.
 *
 * Catches direct construction (`Cls(...)`), Pydantic validation/construct methods
 * (`.model_validate*`, `.model_construct`, `.parse_*`, `.from_orm`), `TypeAdapter`,
 * `typing.cast`, `.model_copy(update=...)`, `__new__`, and foreign subclassing,
 * while exempting owning services, entry states, `isinstance`/`issubclass`, and
 * governed `@client` methods deserializing strictly their own declared return types.
 */

import { baseObjectSrn, parseSrn, stripSrnVersion, type V1Finding } from "../../../contracts/v1/index";
import { computePyBlockEnd, PyCursor } from "./py-expr";
import type { PyLexResult, PyTok } from "./py-lex";
import type { SourceFileInput, WorkspaceTypeIndex } from "./type-index";

export interface PyClientDeserRange {
  readonly start: number;
  readonly end: number;
  /** Unversioned SRNs (`srn:obj:owner/Name#state`) the client legitimately receives as `out`. */
  readonly allowedOutSrns: ReadonlySet<string>;
}

const PYDANTIC_CTORS = new Set([
  "model_validate", "model_validate_json", "model_validate_strings", "model_construct",
  "parse_obj", "parse_raw", "parse_file", "from_orm", "__new__",
]);

interface ForeignMinted {
  readonly srn: string;
  readonly owner: string;
}

function makeLookup(file: SourceFileInput, idx: WorkspaceTypeIndex): (name: string) => ForeignMinted | null {
  return (rawName: string): ForeignMinted | null => {
    const clean = rawName.trim().replace(/^["']|["']$/g, "");
    if (!clean) return null;
    const res = idx.resolveSymbol(file.path, clean);
    if (!res.ok || res.entry.kind !== "obj" || res.entry.stateKind !== "minted") return null;
    const owner = res.entry.owner ?? parseSrn(res.entry.srn)?.owner;
    if (!owner || owner === file.service) return null;
    return { srn: res.entry.srn, owner };
  };
}

function isAllowedDeser(pos: number, srn: string, ranges: readonly PyClientDeserRange[]): boolean {
  const unver = stripSrnVersion(srn);
  const base = baseObjectSrn(srn);
  return ranges.some((r) => pos >= r.start && pos < r.end && (r.allowedOutSrns.has(unver) || (base !== null && r.allowedOutSrns.has(base))));
}

function readDottedIdent(toks: readonly PyTok[], start: number): { readonly name: string; readonly next: number } | null {
  if (toks[start]?.kind !== "ident") return null;
  const parts = [toks[start]!.value];
  let k = start + 1;
  while (toks[k]?.kind === "punct" && toks[k]!.value === "." && toks[k + 1]?.kind === "ident") {
    parts.push(toks[k + 1]!.value);
    k += 2;
  }
  return { name: parts.join("."), next: k };
}

/** Collect variable -> foreign minted info from annotations (`x: VerifiedSession`) inside functions/module. */
function collectForeignMintedVars(toks: readonly PyTok[], lookup: (name: string) => ForeignMinted | null): Map<string, ForeignMinted> {
  const vars = new Map<string, ForeignMinted>();
  for (let i = 0; i < toks.length - 2; i++) {
    const t = toks[i]!;
    if (t.kind !== "ident" || toks[i + 1]?.value !== ":") continue;
    const prev = toks[i - 1];
    if (prev?.kind === "ident" && (prev.value === "def" || prev.value === "class")) continue;
    for (let k = i + 2; k < Math.min(toks.length, i + 8); k++) {
      const tk = toks[k]!;
      if (tk.kind === "newline" || tk.value === "," || tk.value === ")" || tk.value === "=") break;
      if (tk.kind === "ident") {
        const hit = lookup(tk.value);
        if (hit) { vars.set(t.value, hit); break; }
      }
    }
  }
  return vars;
}

export function detectPyForeignMinted(
  file: SourceFileInput,
  lex: PyLexResult,
  idx: WorkspaceTypeIndex,
  clientAllowRanges: readonly PyClientDeserRange[],
): V1Finding[] {
  const findings: V1Finding[] = [];
  const lookup = makeLookup(file, idx);
  const typedVars = collectForeignMintedVars(lex.toks, lookup);
  const seen = new Set<string>();

  const emit = (line: number, symbol: string, hit: ForeignMinted, detail: string) => {
    const key = `${line}:${symbol}:${hit.srn}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      gate: "G-Mint",
      slug: "mint-owner-violation",
      tier: "error",
      file: file.path,
      line,
      symbol,
      message: `Service '${file.service}' ${detail} foreign minted state '${hit.srn}' owned by '${hit.owner}'`,
      fix: `Move construction of '${hit.srn}' into owning service '${hit.owner}' or obtain it via a governed @client`,
    });
  };

  const scan = (toks: readonly PyTok[], hostIdxOverride?: number): void => {
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]!;
      const checkPos = hostIdxOverride ?? i;

      // 1. Foreign subclassing: `class Fake(VerifiedSession):`
      if (t.kind === "ident" && t.value === "class" && toks[i + 1]?.kind === "ident" && toks[i + 2]?.value === "(") {
        const clsName = toks[i + 1]!.value;
        const c = new PyCursor(toks, i + 3);
        let depth = 1;
        while (c.pos < toks.length && depth > 0) {
          const cur = c.peek()!;
          if (cur.kind === "punct") {
            if (cur.value === "(" || cur.value === "[") depth++;
            else if (cur.value === ")" || cur.value === "]") depth--;
            c.pos++;
            continue;
          }
          if (cur.kind === "ident") {
            const d = readDottedIdent(toks, c.pos)!;
            const hit = lookup(d.name);
            if (hit) emit(t.line, clsName, hit, "subclasses");
            c.pos = d.next;
            continue;
          }
          c.pos++;
        }
        continue;
      }

      if (t.kind !== "ident") continue;

      // 2. `TypeAdapter(VerifiedSession)` / `TypeAdapter(ApiEnvelope[VerifiedSession])` / `cast(VerifiedSession, raw)`
      if ((t.value === "TypeAdapter" || t.value === "cast") && toks[i + 1]?.value === "(") {
        const detail = t.value === "TypeAdapter" ? "deserializes" : "casts to";
        let k = i + 2;
        let pDepth = 0;
        while (k < toks.length) {
          const cur = toks[k]!;
          if (pDepth === 0 && (cur.value === "," || cur.value === ")")) break;
          if (cur.value === "(" || cur.value === "[") { pDepth++; k++; continue; }
          if (cur.value === ")" || cur.value === "]") { pDepth--; k++; continue; }
          if (cur.kind === "ident") {
            const d = readDottedIdent(toks, k)!;
            const hit = lookup(d.name);
            if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
              emit(t.line, `${t.value}(${d.name})`, hit, detail);
            }
            k = d.next;
            continue;
          }
          if (cur.kind === "string") {
            const hit = lookup(cur.value);
            if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
              emit(t.line, `${t.value}(${cur.value})`, hit, detail);
            }
          }
          k++;
        }
        continue;
      }

      // 4. `object.__new__(VerifiedSession)`
      if (t.value === "__new__" && toks[i + 1]?.value === "(" && toks[i - 1]?.value === ".") {
        const arg = toks[i + 2];
        const d = arg?.kind === "ident" ? readDottedIdent(toks, i + 2) : null;
        const hit = d ? lookup(d.name) : null;
        if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
          emit(t.line, `${toks[i - 2]?.value ?? "object"}.__new__`, hit, "allocates");
        }
        continue;
      }

      // 5. `session.model_copy(update=...)` on a variable typed as foreign minted
      if (t.value === "model_copy" && toks[i + 1]?.value === "(" && toks[i - 1]?.value === "." && toks[i - 2]?.kind === "ident") {
        const hit = typedVars.get(toks[i - 2]!.value);
        if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
          emit(t.line, `${toks[i - 2]!.value}.model_copy`, hit, "clones/mutates");
        }
        continue;
      }

      // 6. `ApiEnvelope[VerifiedSession].model_validate(...)` (generic wrapper deserialization)
      if (PYDANTIC_CTORS.has(t.value) && toks[i + 1]?.value === "(" && toks[i - 1]?.value === "." && toks[i - 2]?.value === "]") {
        let k = i - 3;
        let bDepth = 1;
        while (k >= 0 && bDepth > 0) {
          if (toks[k]!.value === "]") bDepth++;
          else if (toks[k]!.value === "[") bDepth--;
          else if (toks[k]!.kind === "ident") {
            const hit = lookup(toks[k]!.value);
            if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
              emit(t.line, `${toks[k]!.value}.${t.value}`, hit, "deserializes");
            }
          }
          k--;
        }
        continue;
      }

      // Skip dotted tail tokens (`a.b` handled from `a`)
      if (toks[i - 1]?.value === ".") continue;
      const prev = toks[i - 1];
      if (prev?.kind === "ident" && (prev.value === "class" || prev.value === "def" || prev.value === "from" || prev.value === "import")) continue;
      if (prev?.kind === "punct" && prev.value === "@") continue;

      const dotted = readDottedIdent(toks, i);
      if (!dotted) continue;
      const after = toks[dotted.next];
      if (after?.kind !== "punct" || after.value !== "(") continue;

      const parts = dotted.name.split(".");
      const tail = parts[parts.length - 1]!;
      // 7. Classmethod constructor `VerifiedSession.model_validate(...)` / `models.VS.model_construct(...)` / `VS.__new__(...)`
      if (parts.length >= 2 && PYDANTIC_CTORS.has(tail)) {
        const clsName = parts.slice(0, -1).join(".");
        const hit = lookup(clsName);
        if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
          emit(t.line, `${clsName}.${tail}`, hit, "constructs");
        }
        continue;
      }
      // 8. Direct constructor `VerifiedSession(...)` / `models.VerifiedSession(...)`
      const hit = lookup(dotted.name);
      if (hit && !isAllowedDeser(checkPos, hit.srn, clientAllowRanges)) {
        emit(t.line, dotted.name, hit, "constructs");
      }
    }
  };

  scan(lex.toks);
  for (const fe of lex.fStringExprs) scan(fe.toks, fe.hostTokIdx);
  return findings;
}

export { computePyBlockEnd };
