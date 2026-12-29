/** Property packs the kernel resolves without the host supplying them. */

import type { PropertyPackSpec } from "../../contracts/v2/descriptors";
import { ArchPropertyPack } from "./arch";
import { FinancePropertyPack } from "./finance";

export * from "./arch";
export * from "./finance";

/** Keyed by the symbol `defineEstate({ packs: [...] })` names the pack with. */
export const SHIPPED_PACKS: Readonly<Record<string, PropertyPackSpec>> = Object.freeze({ ArchPropertyPack, FinancePropertyPack });
