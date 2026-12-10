/**
 * The static readers alone (`@sibylline-labs/pragma/static`): catalogues, event and door
 * descriptors and the descriptor helpers, with no file system, scanner or graph dependency.
 * For frameworks that test their descriptors against the reader.
 */

export * from "./catalogue";
export * from "./define";
export * from "./descriptors";
export * from "./types";
export * from "../entrypoints/define";
export * from "../entrypoints/descriptor";
export * from "../entrypoints/fields";
export * from "../entrypoints/types";
