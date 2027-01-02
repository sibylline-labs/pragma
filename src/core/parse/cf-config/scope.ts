/** Lexical scopes of the static evaluator, and the value that stands for "cannot be known". Pure (zero I/O). */

export const OPAQUE: unique symbol = Symbol("opaque");

export class Scope {
  private readonly vars = new Map<string, () => unknown>();
  constructor(private readonly parent?: Scope) {}

  /** Bind a name to a value computed on first use, so a declaration may follow its uses. */
  bind(name: string, read: () => unknown): void {
    let state: "new" | "busy" | "done" = "new";
    let value: unknown;
    this.vars.set(name, () => {
      if (state === "busy") return OPAQUE;
      if (state === "new") {
        state = "busy";
        value = read();
        state = "done";
      }
      return value;
    });
  }

  get(name: string): unknown {
    const read = this.vars.get(name);
    if (read !== undefined) return read();
    return this.parent === undefined ? OPAQUE : this.parent.get(name);
  }
}
