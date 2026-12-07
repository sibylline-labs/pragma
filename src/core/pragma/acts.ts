/**
 * `@pragma:acts` / `eris:acts` pragma family and estate object registry.
 */

import type { ActsSlug } from "../../contracts/errors";
import {
  INVARIANT_SRN_RE,
  invariantSrn,
  isSrn,
  OBJECT_NAME_RE,
  OBJECT_SRN_RE,
  objectSrn,
  SERVICE_NAME_RE,
} from "../../contracts/srn";
import {
  byPosition,
  LINE_COMMENT_RE,
  openPragmaPass,
  unknownKeys,
  yamlKindOf,
  type AstGrepMatch,
  type PragmaDiagnostic,
  type PragmaError,
  type PragmaFamily,
} from "./core";

export const ACTS_MARKERS = ["@pragma:acts", "pragma:acts", "eris:acts", "@eris:acts"] as const;
const ACTS_KEYS = ["because", "fail", "form", "implements", "object"] as const;
const DERIVED_KEYS = new Set(["act", "to", "from", "admits", "enforces", "raises", "invariant"]);

const ACTS_PRAGMA_IDS = new Set(["python-acts-pragma", "ts-acts-pragma", "tsx-acts-pragma"]);
const ACTS_MARKER_IDS = new Set(["python-acts-marker", "ts-acts-marker", "tsx-acts-marker"]);

export type ObjectRef = { owner: string; name: string };
export type ObjectRegistry = { size: number; owners: Map<string, string[]> };

export type ObjectResolution =
  | { kind: "hit"; owner: string; srn: string }
  | { kind: "empty" }
  | { kind: "ambiguous"; owners: string[] }
  | { kind: "miss" };

export function indexObjectRegistry(objects: readonly ObjectRef[], who: string): ObjectRegistry {
  const owners = new Map<string, Set<string>>();
  for (const o of objects) {
    if (
      typeof o?.owner !== "string" ||
      !SERVICE_NAME_RE.test(o.owner) ||
      typeof o?.name !== "string" ||
      !OBJECT_NAME_RE.test(o.name)
    ) {
      throw new Error(`${who}: invalid objects entry ${JSON.stringify(o)}`);
    }
    const set = owners.get(o.name) ?? new Set<string>();
    set.add(o.owner);
    owners.set(o.name, set);
  }
  const sorted = new Map([...owners].map(([n, s]) => [n, [...s].sort()] as [string, string[]]));
  return { size: objects.length, owners: sorted };
}

export function resolveObjectName(registry: ObjectRegistry, name: string): ObjectResolution {
  if (registry.size === 0) return { kind: "empty" };
  const owners = registry.owners.get(name) ?? [];
  if (owners.length > 1) return { kind: "ambiguous", owners };
  if (owners.length === 1) return { kind: "hit", owner: owners[0]!, srn: objectSrn(owners[0]!, name) };
  return { kind: "miss" };
}

export type ActsEntry = {
  file: string;
  line: number;
  marker_line: number;
  symbol: string;
  class: string | null;
  outer: string | null;
  object: string | null;
  object_unresolved?: string;
  fail?: "open" | "closed";
  because?: string;
  implements?: string;
  implements_unresolved?: string;
  form?: string;
  restates?: string[];
};

export type ActsError = PragmaError<ActsSlug>;
export type ActsLiftOut = { acts: ActsEntry[]; errors: ActsError[] };

type Parsed = Pick<
  ActsEntry,
  "object" | "object_unresolved" | "fail" | "because" | "implements" | "implements_unresolved" | "form" | "restates"
>;

export function validateActsBlock(
  parsed: Record<string, unknown>,
  registry: ObjectRegistry,
): Parsed | PragmaDiagnostic<ActsSlug> {
  const malformed = (reason: string): PragmaDiagnostic<ActsSlug> => ({ reason, slug: "acts-block-malformed" });
  const invalid = (reason: string): PragmaDiagnostic<ActsSlug> => ({ reason, slug: "acts-srn-invalid" });

  const unknown = unknownKeys(parsed, ACTS_KEYS);
  if (unknown.length > 0) {
    const derived = unknown.filter((k) => DERIVED_KEYS.has(k));
    const hint = derived.length > 0 ? ` (${derived.join(", ")} derived from object anchor, not authored)` : "";
    return malformed(`unknown key(s) in acts block: ${unknown.join(", ")} (allowed: ${ACTS_KEYS.join(", ")})${hint}`);
  }
  if (!("object" in parsed) || parsed.object === null) {
    return malformed("`object` is required — name the governed object or its contract SRN");
  }
  if (typeof parsed.object !== "string") {
    return malformed(`\`object\` must be a string, got ${yamlKindOf(parsed.object)}`);
  }

  let object: string | null = null;
  let objectOwner: string | null = null;
  let objectName: string;
  let objectUnresolved: string | undefined;

  if (parsed.object.startsWith("srn:")) {
    const m = OBJECT_SRN_RE.exec(parsed.object);
    if (!m || !isSrn(parsed.object)) {
      return invalid(`\`object\` is not an object contract SRN: ${parsed.object}`);
    }
    object = parsed.object;
    objectOwner = m[1]!;
    objectName = m[2]!;
  } else {
    if (!OBJECT_NAME_RE.test(parsed.object)) {
      return invalid(`\`object\` is neither a bare object name nor an object contract SRN: ${parsed.object}`);
    }
    objectName = parsed.object;
    const res = resolveObjectName(registry, parsed.object);
    if (res.kind === "empty") {
      return {
        reason: `bare object \`${parsed.object}\` cannot resolve without any manifest \`discover.objects\``,
        slug: "acts-owner-unresolved",
      };
    }
    if (res.kind === "ambiguous") {
      return {
        reason: `bare object \`${parsed.object}\` has multiple owners (${res.owners.join(", ")}); use a full SRN`,
        slug: "acts-owner-unresolved",
      };
    }
    if (res.kind === "hit") {
      object = res.srn;
      objectOwner = res.owner;
    } else {
      objectUnresolved = parsed.object;
    }
  }

  const out: Parsed = { object };
  if (objectUnresolved !== undefined) out.object_unresolved = objectUnresolved;

  if ("fail" in parsed && parsed.fail !== null) {
    if (parsed.fail !== "open" && parsed.fail !== "closed") {
      return malformed(`\`fail\` must be "open" or "closed", got ${JSON.stringify(parsed.fail)}`);
    }
    out.fail = parsed.fail;
    if (parsed.fail === "closed") out.restates = ["fail"];
  }

  if ("because" in parsed && parsed.because !== null) {
    if (typeof parsed.because !== "string") {
      return malformed(`\`because\` must be a string, got ${yamlKindOf(parsed.because)}`);
    }
    if (out.fail !== "open") {
      return malformed("`because` is valid only alongside `fail: open`");
    }
    out.because = parsed.because;
  }

  if ("implements" in parsed && parsed.implements !== null) {
    if (typeof parsed.implements !== "string") {
      return malformed(`\`implements\` must be a string, got ${yamlKindOf(parsed.implements)}`);
    }
    if (parsed.implements.startsWith("srn:")) {
      const m = INVARIANT_SRN_RE.exec(parsed.implements);
      if (!m || !isSrn(parsed.implements)) {
        return invalid(`\`implements\` is not an invariant contract SRN: ${parsed.implements}`);
      }
      if (objectOwner !== null && (m[1] !== objectOwner || m[2] !== objectName)) {
        return invalid(`\`implements\` SRN belongs to ${m[1]}/${m[2]}, not ${objectOwner}/${objectName}`);
      }
      out.implements = parsed.implements;
    } else {
      if (!OBJECT_NAME_RE.test(parsed.implements)) {
        return invalid(`\`implements\` is neither an invariant name nor SRN: ${parsed.implements}`);
      }
      if (objectOwner !== null) out.implements = invariantSrn(objectOwner, objectName, parsed.implements);
      else out.implements_unresolved = parsed.implements;
    }
  }

  if ("form" in parsed && parsed.form !== null) {
    if (typeof parsed.form !== "string" || !OBJECT_NAME_RE.test(parsed.form)) {
      return malformed(`\`form\` must be a valid form identifier, got ${JSON.stringify(parsed.form)}`);
    }
    out.form = parsed.form;
  }

  return out;
}

function buildActsFamily(registry: ObjectRegistry): PragmaFamily<ActsSlug, Parsed> {
  return {
    markers: ACTS_MARKERS,
    pragmaRuleIds: ACTS_PRAGMA_IDS,
    markerRuleIds: ACTS_MARKER_IDS,
    keys: ACTS_KEYS,
    validate: (parsed) => validateActsBlock(parsed, registry),
    diagnostics: {
      noMarker: { reason: "no @pragma:acts marker line found in block", slug: "acts-block-malformed" },
      duplicateMarker: { reason: "multiple @pragma:acts markers in one comment block", slug: "acts-duplicate-marker" },
      noBlock: { reason: "@pragma:acts has no indented YAML body", slug: "acts-block-malformed" },
      invalidYaml: (d) => ({ reason: `invalid YAML in acts block: ${d}`, slug: "acts-block-malformed" }),
      notMapping: (k) => ({ reason: `acts block must be a YAML mapping, got ${k}`, slug: "acts-block-malformed" }),
      duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in acts block`, slug: "acts-duplicate-key" }),
      unliftedMarker: (text) =>
        LINE_COMMENT_RE.test(text)
          ? { reason: "@pragma:acts in a // line comment (use a /** */ JSDoc block)", slug: "acts-line-comment" }
          : {
              reason: "@pragma:acts authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
              slug: "acts-marker-unlifted",
            },
    },
  };
}

export function liftActs(matches: readonly AstGrepMatch[], objects: readonly ObjectRef[] = []): ActsLiftOut {
  const registry = indexObjectRegistry(objects, "acts lift");
  const pass = openPragmaPass(buildActsFamily(registry), matches);
  const acts: ActsEntry[] = [];
  const errors: ActsError[] = [];

  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const text = m.text ?? "";
    const single = m.metaVariables?.single ?? {};
    const cls = single.CLASS?.text ?? null;
    const outer = single.OUTER?.text ?? null;
    const bare = single.SYMBOL?.text ?? "";
    const symbol = [cls, outer, bare].filter(Boolean).join(".");

    const res = pass.read(text);
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    acts.push({ file, line, marker_line: markerLine, symbol, class: cls, outer, ...res.value });
  }

  errors.push(...pass.reconcile([...acts, ...errors]));
  acts.sort(byPosition);
  errors.sort(byPosition);
  return { acts, errors };
}
