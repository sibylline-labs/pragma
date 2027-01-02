/** Syntax tree of the TypeScript subset a `cloudflare.config.ts` is read in. */

export type Expr =
  | { readonly t: "lit"; readonly v: string | number | boolean | null | undefined; readonly line: number }
  | { readonly t: "tmpl"; readonly parts: readonly (string | Expr)[]; readonly line: number }
  | { readonly t: "arr"; readonly items: readonly { readonly spread: boolean; readonly e: Expr }[]; readonly line: number }
  | { readonly t: "obj"; readonly members: readonly Member[]; readonly line: number }
  | { readonly t: "id"; readonly name: string; readonly line: number }
  | { readonly t: "get"; readonly obj: Expr; readonly key: Expr; readonly line: number }
  | { readonly t: "call"; readonly fn: Expr; readonly args: readonly Expr[]; readonly line: number }
  | { readonly t: "fn"; readonly params: readonly Param[]; readonly body: Expr | readonly Stmt[]; readonly line: number }
  | { readonly t: "cond"; readonly test: Expr; readonly yes: Expr; readonly no: Expr; readonly line: number }
  | { readonly t: "bin"; readonly op: string; readonly l: Expr; readonly r: Expr; readonly line: number }
  | { readonly t: "not"; readonly e: Expr; readonly line: number }
  /** Anything outside the subset: its value is unknown, never guessed. */
  | { readonly t: "opaque"; readonly line: number };

/** An object member; a null key is a spread. */
export type Member = { readonly key: Expr | null; readonly value: Expr };

/** `a`, or `{ a, b: c }`: the local names it binds, each with the property it reads. */
export type Pattern = { readonly name: string } | { readonly props: readonly { readonly key: string; readonly name: string; readonly init?: Expr }[] };
export type Param = { readonly pattern: Pattern; readonly init?: Expr };

export type Stmt =
  | { readonly t: "const"; readonly pattern: Pattern; readonly init: Expr; readonly line: number }
  | { readonly t: "return"; readonly e: Expr; readonly line: number }
  | { readonly t: "if"; readonly test: Expr; readonly yes: readonly Stmt[]; readonly no: readonly Stmt[]; readonly line: number }
  | { readonly t: "switch"; readonly on: Expr; readonly cases: readonly { readonly test: Expr | null; readonly body: readonly Stmt[] }[]; readonly line: number }
  | { readonly t: "block"; readonly body: readonly Stmt[]; readonly line: number }
  | { readonly t: "break"; readonly line: number }
  | { readonly t: "default"; readonly e: Expr; readonly line: number }
  /** `imported` is null for a namespace import. */
  | { readonly t: "import"; readonly from: string; readonly names: readonly { readonly imported: string | null; readonly local: string }[]; readonly line: number }
  /** A statement the reader cannot run. Reaching one refuses the config. */
  | { readonly t: "unsupported"; readonly what: string; readonly line: number };

/** Why a config cannot be read statically. The message names a line or a key path, never a value. */
export class ConfigUnreadable extends Error {}

/** The config reached a `throw`, so it does not accept the mode it was read in. */
export class ModeRefused extends ConfigUnreadable {}

/** A mode no config names: it finds what `mode` does when it matches none of the literals. */
export const OTHER_MODE = "(other)";

export const CONFIG_MODULES = new Set(["cf/config", "@cloudflare/config", "@cloudflare/config/public"]);
export const IDENTITIES = new Set(["defineConfig", "defineWorker", "defineContainer"]);
export const BUILDERS = new Set(["bindings", "triggers", "exports"]);
