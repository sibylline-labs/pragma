/**
 * Holds every SRN a parser read to the kind the graph schema accepts in that field, so a
 * wrong one is a finding here and not a crash at assembly. Zero I/O.
 */

import {
  V1AnchorSrnSchema,
  V1ObjSrnSchema,
  V1SrnSchema,
  V1WireSrnSchema,
  type TrustAnchorExpr,
  type V1Finding,
} from "../../contracts/index";
import type { ParsedClientDecl, ParsedDoorDecl, ParsedObjectDecl, ParsedTransitionDecl } from "./ir";

interface Site {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
}

interface Schema {
  safeParse(value: string): { readonly success: boolean };
}

export function srnKindChecker(findings: V1Finding[]) {
  const ok = (site: Site, field: string, value: string, schema: Schema): boolean => {
    if (schema.safeParse(value).success) return true;
    findings.push({
      gate: "G-Boundary", slug: "srn-kind-invalid", tier: "error", file: site.file, line: site.line, symbol: site.symbol,
      message: `'${value}' is not a kind of SRN that '${field}' accepts, so it was left out of the graph`,
      fix: `Name the right kind of SRN in '${field}'`,
    });
    return false;
  };
  const list = (site: Site, field: string, values: readonly string[], schema: Schema): string[] =>
    values.filter((v) => ok(site, field, v, schema));
  const optional = (site: Site, field: string, value: string | undefined, schema: Schema): string | undefined =>
    value !== undefined && ok(site, field, value, schema) ? value : undefined;
  /** One bad operand voids the whole anchor: dropping just that operand could weaken an `allOf`. */
  const anchorOk = (site: Site, anchor: TrustAnchorExpr): boolean => {
    if ("srn" in anchor) return ok(site, "anchor", anchor.srn, V1AnchorSrnSchema);
    return ("allOf" in anchor ? anchor.allOf : anchor.anyOf).map((a) => anchorOk(site, a)).every(Boolean);
  };
  const anchorOf = (site: Site, anchor: TrustAnchorExpr | null): TrustAnchorExpr | null =>
    anchor && anchorOk(site, anchor) ? anchor : null;
  const edge = <T extends Site & { readonly envelope?: string; readonly guards?: readonly string[] }>(d: T): T => {
    const { envelope, guards, ...rest } = d;
    const wire = optional(d, "envelope", envelope, V1WireSrnSchema);
    return {
      ...rest, ...(wire ? { envelope: wire } : {}), ...(guards ? { guards: list(d, "guards", guards, V1SrnSchema) } : {}),
    } as unknown as T;
  };

  return {
    door(d: ParsedDoorDecl): ParsedDoorDecl {
      const { from, mints, ...rest } = edge(d);
      const source = optional(d, "from", from, V1SrnSchema);
      const minted = mints?.flatMap((m) => {
        const froms = m.from ? list(d, "mints.from", m.from, V1ObjSrnSchema) : undefined;
        if (!ok(d, "mints", m.to, V1ObjSrnSchema) || froms?.length !== m.from?.length) return [];
        return [{ ...m, ...(m.anchor !== undefined ? { anchor: anchorOf(d, m.anchor) } : {}) }];
      });
      return {
        ...rest, accepts: list(d, "accepts", d.accepts, V1ObjSrnSchema),
        ...(d.returns ? { returns: list(d, "returns", d.returns, V1ObjSrnSchema) } : {}),
        ...(source ? { from: source } : {}), ...(minted && minted.length > 0 ? { mints: minted } : {}),
      };
    },
    /** A client with no usable end has no edge to draw. */
    client(c: ParsedClientDecl): ParsedClientDecl[] {
      if (![ok(c, "from", c.from, V1SrnSchema), ok(c, "to", c.to, V1SrnSchema)].every(Boolean)) return [];
      return [{ ...edge(c), in: list(c, "in", c.in, V1ObjSrnSchema), out: list(c, "out", c.out, V1ObjSrnSchema) }];
    },
    transition(t: ParsedTransitionDecl): ParsedTransitionDecl[] {
      const from = list(t, "from", t.from, V1ObjSrnSchema);
      if (!ok(t, "to", t.to, V1ObjSrnSchema) || from.length !== t.from.length) return [];
      return [{ ...t, anchor: anchorOf(t, t.anchor) }];
    },
    object(o: ParsedObjectDecl): ParsedObjectDecl {
      return o.derived_from ? { ...o, derived_from: list(o, "derived_from", o.derived_from, V1SrnSchema) } : o;
    },
  };
}
