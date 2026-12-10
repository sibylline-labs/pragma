/**
 * `@pragma:entry` / `eris:entry` pragma family: an external door authored at its site, for
 * hosts no descriptor or wrangler config derives (a web app's layout, a FastAPI or Express
 * route). The body is the door descriptor's fields as YAML.
 */

import type { EntrySlug } from "../../contracts/errors";
import { DOOR_KEYS, validateDoorFields } from "../entrypoints/fields";
import type { DoorFields, DoorSite } from "../entrypoints/types";
import { byPosition, LINE_COMMENT_RE, openPragmaPass, type AstGrepMatch, type PragmaError, type PragmaFamily } from "./core";

export const ENTRY_MARKERS = ["@pragma:entry", "pragma:entry", "eris:entry", "@eris:entry"] as const;
const ENTRY_PRAGMA_IDS = new Set(["python-entry-pragma", "ts-entry-pragma", "tsx-entry-pragma"]);
const ENTRY_MARKER_IDS = new Set(["python-entry-marker", "ts-entry-marker", "tsx-entry-marker"]);

export type EntryEntry = DoorSite & { readonly marker_line: number };
export type EntryError = PragmaError<EntrySlug>;
export type EntryLiftOut = { entries: EntryEntry[]; errors: EntryError[] };

const ENTRY_FAMILY: PragmaFamily<EntrySlug, DoorFields> = {
  markers: ENTRY_MARKERS,
  pragmaRuleIds: ENTRY_PRAGMA_IDS,
  markerRuleIds: ENTRY_MARKER_IDS,
  keys: DOOR_KEYS,
  validate: validateDoorFields,
  diagnostics: {
    noMarker: { reason: "no @pragma:entry marker line found in block", slug: "entry-block-malformed" },
    duplicateMarker: { reason: "multiple @pragma:entry markers in one comment block", slug: "entry-duplicate-marker" },
    noBlock: { reason: "@pragma:entry has no indented YAML body", slug: "entry-block-malformed" },
    invalidYaml: (d) => ({ reason: `invalid YAML in entry block: ${d}`, slug: "entry-block-malformed" }),
    notMapping: (k) => ({ reason: `entry block must be a YAML mapping, got ${k}`, slug: "entry-block-malformed" }),
    duplicateKey: (k) => ({ reason: `duplicate key \`${k}\` in entry block`, slug: "entry-duplicate-key" }),
    unliftedMarker: (text) =>
      LINE_COMMENT_RE.test(text)
        ? { reason: "@pragma:entry in a // line comment (use a /** */ JSDoc block)", slug: "entry-line-comment" }
        : {
            reason: "@pragma:entry authored here could not be lifted (must sit in a function docstring or /** */ JSDoc directly above a declaration)",
            slug: "entry-marker-unlifted",
          },
  },
};

export function liftEntries(matches: readonly AstGrepMatch[]): EntryLiftOut {
  const pass = openPragmaPass(ENTRY_FAMILY, matches);
  const entries: EntryEntry[] = [];
  const errors: EntryError[] = [];
  for (const m of pass.pragmas) {
    const file = m.file;
    const line = (m.range?.start?.line ?? 0) + 1;
    const single = m.metaVariables?.single ?? {};
    const cls = single.CLASS?.text ?? null;
    const bare = single.SYMBOL?.text ?? "";
    const symbol = cls ? `${cls}.${bare}` : bare;
    const res = pass.read(m.text ?? "");
    const markerLine = res.markerIndex === null ? line : line + res.markerIndex;
    if ("reason" in res) {
      errors.push({ file, line, marker_line: markerLine, symbol, message: `line ${markerLine}: ${res.reason}`, slug: res.slug });
      continue;
    }
    entries.push({ ...res.value, file, line: markerLine, marker_line: markerLine, symbol, source: "pragma" });
  }
  errors.push(...pass.reconcile([...entries, ...errors]));
  entries.sort(byPosition);
  errors.sort(byPosition);
  return { entries, errors };
}
