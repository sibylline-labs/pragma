/**
 * Fail-closed parser for `open: { because: "<justification>" }` on v1 doors and clients.
 * Emits blocking `posture-open-unjustified` whenever `open` is authored without a
 * non-empty static string literal `because` within contract bounds. Zero I/O.
 */

import { V1_FIELD_BOUNDS, type V1Finding, type V1OpenReason } from "../../../contracts/v1/index";
import type { StaticExpr } from "./expr-eval";

export interface OpenReasonContext {
  readonly file: string;
  readonly line: number;
  readonly symbol: string;
  readonly kind: "Door" | "Client";
}

/** Extract a valid static `V1OpenReason`, or emit `posture-open-unjustified` and return undefined. */
export function parseOpenReason(
  cfg: StaticExpr | undefined,
  ctx: OpenReasonContext,
  findings: V1Finding[],
): V1OpenReason | undefined {
  if (!cfg || cfg.t !== "obj") return undefined;
  const openMembers = cfg.members.filter((m) => m.key === "open");
  if (openMembers.length === 0) return undefined;

  let valid: string | undefined;
  let invalid = false;
  for (const om of openMembers) {
    const v = om.value;
    if (v.t !== "obj" || v.members.some((m) => m.key === null)) {
      invalid = true;
      continue;
    }
    const becauseMembers = v.members.filter((m) => m.key === "because");
    if (
      becauseMembers.length === 0 ||
      becauseMembers.some(
        (m) => m.value.t !== "str" || m.value.v.trim().length === 0 || m.value.v.length > V1_FIELD_BOUNDS.because,
      )
    ) {
      invalid = true;
      continue;
    }
    valid = (becauseMembers[becauseMembers.length - 1]!.value as { readonly v: string }).v;
  }

  if (invalid || !valid) {
    findings.push({
      gate: "G-Posture",
      slug: "posture-open-unjustified",
      tier: "error",
      file: ctx.file,
      line: openMembers[0]!.line || ctx.line,
      symbol: ctx.symbol,
      message: `${ctx.kind} '${ctx.symbol}' declares \`open\` without a non-empty static string literal \`open.because\``,
      fix: `Provide a non-empty static string literal \`open: { because: "<justification>" }\` (<= ${V1_FIELD_BOUNDS.because} chars) or remove \`open\``,
    });
    return undefined;
  }
  return { because: valid };
}
