/**
 * Catalogues per transport: every `discover.kinds` entry read through a repo-bounded
 * file reader. A catalogue that cannot be read is kept as a failure, never dropped,
 * so it can suppress its transport's catalogue gate. Pure (zero I/O).
 */

import { ANCHOR_REF_RE, type KindsEntry } from "../../contracts/manifest-schema";
import { normalizeQueueSrn, normalizeServiceSrn } from "../../contracts/srn";
import { readKindCatalogue, readSubjectMap, type KindCatalogue } from "./catalogue";

/** What a catalogue governs: one queue, one bus (a service), or every queue (a scalar anchor). */
export type CatalogueTransport = { readonly queue: string } | { readonly service: string } | { readonly anyQueue: true };

export interface ResolvedCatalogue {
  readonly owner: string;
  readonly manifest: string;
  readonly transport: CatalogueTransport;
  readonly catalogue: KindCatalogue;
  readonly subjects?: Readonly<Record<string, readonly string[]>>;
  readonly envelope?: string;
}

export interface CatalogueFailure {
  readonly owner: string;
  readonly manifest: string;
  readonly transport: CatalogueTransport | null;
  readonly anchor: string;
  readonly reason: string;
}

export interface CatalogueSet {
  readonly catalogues: readonly ResolvedCatalogue[];
  readonly failures: readonly CatalogueFailure[];
}

/** One manifest's `discover.kinds`, as declared. */
export interface KindsDeclaration {
  readonly service: string;
  readonly manifest: string;
  readonly kinds: string | readonly KindsEntry[];
}

/** Reads a repo-relative file as text; null when it is missing or outside the repo. */
export type RepoFileReader = (relPath: string) => string | null;

function splitAnchor(ref: string): { path: string; symbol: string } | null {
  if (!ANCHOR_REF_RE.test(ref)) return null;
  const hash = ref.lastIndexOf("#");
  return { path: ref.slice(0, hash), symbol: ref.slice(hash + 1) };
}

/** Read every declared catalogue. A failure is kept, never dropped: it suppresses its transport's gate. */
export function resolveCatalogues(decls: readonly KindsDeclaration[], read: RepoFileReader): CatalogueSet {
  const catalogues: ResolvedCatalogue[] = [];
  const failures: CatalogueFailure[] = [];
  for (const d of decls) {
    const entries: KindsEntry[] =
      typeof d.kinds === "string" ? [{ catalogue: d.kinds } as KindsEntry] : [...d.kinds];
    for (const e of entries) {
      let transport: CatalogueTransport | null = null;
      if (typeof d.kinds === "string") transport = { anyQueue: true };
      else if (e.queue !== undefined) {
        const q = normalizeQueueSrn(e.queue);
        transport = q === null ? null : { queue: q };
      } else if (e.bus !== undefined) {
        const s = normalizeServiceSrn(e.bus);
        transport = s === null ? null : { service: s };
      }
      const fail = (reason: string) => failures.push({ owner: d.service, manifest: d.manifest, transport, anchor: e.catalogue, reason });
      if (transport === null) {
        fail(`transport-invalid: \`${e.queue ?? e.bus}\` is not a valid queue name or service`);
        continue;
      }
      const ref = splitAnchor(e.catalogue);
      if (ref === null) {
        fail("anchor-ref-malformed: name a repo-relative `path.ts#Symbol`");
        continue;
      }
      const text = read(ref.path);
      if (text === null) {
        fail(`anchor-file-unreadable: ${ref.path} does not exist or lies outside the repository`);
        continue;
      }
      const cat = readKindCatalogue({ text, path: ref.path, symbol: ref.symbol });
      if (cat.value === null) {
        fail(cat.reason);
        continue;
      }
      let subjects: Readonly<Record<string, readonly string[]>> | undefined;
      if (e.subjects !== undefined) {
        const sref = splitAnchor(e.subjects);
        const stext = sref === null ? null : read(sref.path);
        if (sref === null || stext === null) {
          fail(`subjects-unreadable: ${e.subjects} does not name a readable \`path.ts#Symbol\``);
          continue;
        }
        const s = readSubjectMap({ text: stext, path: sref.path, symbol: sref.symbol });
        if (s.value === null) {
          fail(s.reason);
          continue;
        }
        subjects = s.value;
      }
      catalogues.push({
        owner: d.service,
        manifest: d.manifest,
        transport,
        catalogue: cat.value,
        ...(subjects !== undefined ? { subjects } : {}),
        ...(e.envelope !== undefined ? { envelope: e.envelope } : {}),
      });
    }
  }
  return { catalogues, failures };
}

