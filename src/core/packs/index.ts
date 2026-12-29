/** Property packs the kernel resolves without the host supplying them. */

import type { PropertyPackSpec } from "../../contracts/v2/descriptors";
import { ArchPropertyPack } from "./arch";

export * from "./arch";

/** Keyed by the symbol `defineEstate({ packs: [...] })` names the pack with. */
export const SHIPPED_PACKS: Readonly<Record<string, PropertyPackSpec>> = Object.freeze({ ArchPropertyPack });
