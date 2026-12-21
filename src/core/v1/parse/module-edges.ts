/**
 * Pure static TypeScript `import` and `export ... from` module-edge extractor
 * built over `lexTs` tokens. Zero I/O.
 */

import { literalOf, type LexTok } from "../../events/lex";

export interface FileImport {
  readonly local: string;
  readonly imported: string;
  readonly from: string;
  readonly line: number;
}

export interface FileReExport {
  readonly exported: string;
  readonly local: string;
  readonly from: string;
  readonly line: number;
}

export interface LocalExportAlias {
  readonly exported: string;
  readonly local: string;
  readonly line: number;
}

export function extractModuleEdges(toks: readonly LexTok[]): {
  readonly imports: FileImport[];
  readonly reExports: FileReExport[];
  readonly localExports: LocalExportAlias[];
} {
  const imports: FileImport[] = [];
  const reExports: FileReExport[] = [];
  const localExports: LocalExportAlias[] = [];
  let depth = 0;

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.kind === "punct") {
      if (t.value === "{" || t.value === "(" || t.value === "[") depth++;
      else if (t.value === "}" || t.value === ")" || t.value === "]") depth--;
      continue;
    }
    if (depth !== 0 || t.kind !== "ident") continue;

    if (t.value === "import") {
      let j = i + 1;
      if (toks[j]?.kind === "ident" && toks[j]!.value === "type") j++;
      if (toks[j]?.kind === "punct" && toks[j]!.value === "*") {
        if (toks[j + 1]?.kind === "ident" && toks[j + 1]!.value === "as" && toks[j + 2]?.kind === "ident") {
          const ns = toks[j + 2]!.value;
          if (toks[j + 3]?.kind === "ident" && toks[j + 3]!.value === "from") {
            const spec = literalOf(toks[j + 4]);
            if (spec !== null) imports.push({ local: ns, imported: "*", from: spec, line: t.line });
          }
        }
        continue;
      }
      let defaultLocal: string | null = null;
      if (toks[j]?.kind === "ident" && toks[j]!.value !== "from") {
        defaultLocal = toks[j]!.value;
        j++;
        if (toks[j]?.kind === "punct" && toks[j]!.value === ",") j++;
      }
      const specs: { imported: string; local: string }[] = [];
      if (toks[j]?.kind === "punct" && toks[j]!.value === "{") {
        j++;
        while (j < toks.length && !(toks[j]!.kind === "punct" && toks[j]!.value === "}")) {
          if (toks[j]!.kind === "ident" && toks[j]!.value === "type" && toks[j + 1]?.kind === "ident") j++;
          if (toks[j]!.kind === "ident") {
            const imported = toks[j]!.value;
            let local = imported;
            j++;
            if (toks[j]?.kind === "ident" && toks[j]!.value === "as" && toks[j + 1]?.kind === "ident") {
              local = toks[j + 1]!.value;
              j += 2;
            }
            specs.push({ imported, local });
          } else j++;
        }
        j++;
      }
      if (toks[j]?.kind === "ident" && toks[j]!.value === "from") {
        const spec = literalOf(toks[j + 1]);
        if (spec !== null) {
          if (defaultLocal) imports.push({ local: defaultLocal, imported: "default", from: spec, line: t.line });
          for (const s of specs) imports.push({ local: s.local, imported: s.imported, from: spec, line: t.line });
        }
      }
      continue;
    }

    if (t.value === "export") {
      let j = i + 1;
      if (toks[j]?.kind === "ident" && toks[j]!.value === "type") j++;
      if (toks[j]?.kind === "punct" && toks[j]!.value === "*") {
        j++;
        let asName = "*";
        if (toks[j]?.kind === "ident" && toks[j]!.value === "as" && toks[j + 1]?.kind === "ident") {
          asName = toks[j + 1]!.value;
          j += 2;
        }
        if (toks[j]?.kind === "ident" && toks[j]!.value === "from") {
          const spec = literalOf(toks[j + 1]);
          if (spec !== null) reExports.push({ exported: asName, local: "*", from: spec, line: t.line });
        }
        continue;
      }
      if (toks[j]?.kind === "punct" && toks[j]!.value === "{") {
        j++;
        const specs: { local: string; exported: string }[] = [];
        while (j < toks.length && !(toks[j]!.kind === "punct" && toks[j]!.value === "}")) {
          if (toks[j]!.kind === "ident" && toks[j]!.value === "type" && toks[j + 1]?.kind === "ident") j++;
          if (toks[j]!.kind === "ident") {
            const local = toks[j]!.value;
            let exported = local;
            j++;
            if (toks[j]?.kind === "ident" && toks[j]!.value === "as" && toks[j + 1]?.kind === "ident") {
              exported = toks[j + 1]!.value;
              j += 2;
            }
            specs.push({ local, exported });
          } else j++;
        }
        j++;
        if (toks[j]?.kind === "ident" && toks[j]!.value === "from") {
          const spec = literalOf(toks[j + 1]);
          if (spec !== null) {
            for (const s of specs) reExports.push({ exported: s.exported, local: s.local, from: spec, line: t.line });
          }
        } else {
          for (const s of specs) localExports.push({ exported: s.exported, local: s.local, line: t.line });
        }
      }
    }
  }
  return { imports, reExports, localExports };
}
