/**
 * Unified coordinator for lifting all eight pragma families and key binding sites
 * from one `ast-grep` match stream. Pure (zero I/O).
 */

import { liftActs, type ActsEntry, type ActsError, type ObjectRef } from "./acts";
import { liftConsumes, type ConsumesEntry, type ConsumesError } from "./consumes";
import type { AstGrepMatch } from "./core";
import { liftEntries, type EntryEntry, type EntryError } from "./entry";
import { liftEmits, type EmitsEntry, type EmitsError } from "./emits";
import { liftKeys, type KeyEntry, type KeyError } from "./key";
import { liftKeySites, type KeySite, type SourceReader } from "./key-python";
import { liftQueues, type QueueEntry, type QueueError } from "./queue";
import { liftSeams, type SeamEntry, type SeamError } from "./seam";
import { liftUses, type UsesEntry, type UsesError } from "./uses";

export * from "./acts";
export * from "./consumes";
export * from "./core";
export * from "./emits";
export * from "./entry";
export * from "./key";
export * from "./key-python";
export * from "./queue";
export * from "./seam";
export * from "./uses";

export interface LiftAllOptions {
  readonly source?: SourceReader;
  readonly eventOwner?: string | null;
  readonly objects?: readonly ObjectRef[];
}

export interface LiftedPragmas {
  readonly seams: SeamEntry[];
  readonly seam_errors: SeamError[];
  readonly keys: KeyEntry[];
  readonly key_errors: KeyError[];
  readonly key_sites: KeySite[];
  readonly uses: UsesEntry[];
  readonly uses_errors: UsesError[];
  readonly emits: EmitsEntry[];
  readonly emits_errors: EmitsError[];
  readonly queues: QueueEntry[];
  readonly queue_errors: QueueError[];
  readonly acts: ActsEntry[];
  readonly acts_errors: ActsError[];
  readonly consumes: ConsumesEntry[];
  readonly consumes_errors: ConsumesError[];
  readonly entries: EntryEntry[];
  readonly entry_errors: EntryError[];
}

export function liftAllPragmas(
  matches: readonly AstGrepMatch[],
  options: LiftAllOptions = {},
): LiftedPragmas {
  const objects = options.objects ?? [];
  const seams = liftSeams(matches, objects);
  const keys = liftKeys(matches, options.source);
  const keySites = liftKeySites(matches);
  const uses = liftUses(matches);
  const emits = liftEmits(matches, options.eventOwner ?? null);
  const queues = liftQueues(matches);
  const acts = liftActs(matches, objects);
  const consumes = liftConsumes(matches);
  const entries = liftEntries(matches);

  return {
    seams: seams.seams,
    seam_errors: seams.errors,
    keys: keys.keys,
    key_errors: keys.errors,
    key_sites: keySites,
    uses: uses.uses,
    uses_errors: uses.errors,
    emits: emits.emits,
    emits_errors: emits.errors,
    queues: queues.queues,
    queue_errors: queues.errors,
    acts: acts.acts,
    acts_errors: acts.errors,
    consumes: consumes.consumes,
    consumes_errors: consumes.errors,
    entries: entries.entries,
    entry_errors: entries.errors,
  };
}
