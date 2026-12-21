/**
 * Flat Surface Resource Name (SRN) grammar for pragma 1.0.0-alpha1.
 * Exactly 8 flat, self-describing schemes: no nested generic brackets,
 * no environment segment in URIs, and no domain-specific node kinds.
 */

export const V1_SRN_MAX_LENGTH = 256;

export const OPAQUE_HTTP_RAW_SRN = "srn:obj:http/raw@1" as const;

export const V1_SRN_KINDS = [
  "svc",
  "door",
  "res",
  "obj",
  "wire",
  "secret",
  "flag",
  "config",
] as const;

export type V1SrnKind = (typeof V1_SRN_KINDS)[number];

export type ParsedSrn =
  | { readonly raw: string; readonly kind: "svc"; readonly owner: string; readonly service: string }
  | {
      readonly raw: string;
      readonly kind: "door";
      readonly owner: string;
      readonly service: string;
      readonly door: string;
    }
  | {
      readonly raw: string;
      readonly kind: "res";
      readonly owner: string;
      readonly provider: string;
      readonly resourceType: string;
      readonly resourceId?: string;
    }
  | {
      readonly raw: string;
      readonly kind: "obj";
      readonly owner: string;
      readonly name: string;
      readonly state?: string;
      readonly version?: string;
    }
  | {
      readonly raw: string;
      readonly kind: "wire";
      readonly owner: string;
      readonly name: string;
      readonly version?: string;
    }
  | { readonly raw: string; readonly kind: "secret"; readonly owner: string; readonly name: string }
  | { readonly raw: string; readonly kind: "flag"; readonly owner: string; readonly name: string }
  | { readonly raw: string; readonly kind: "config"; readonly owner: string; readonly name: string };

const OWNER_SEG = "[a-z0-9][a-z0-9_.-]*";
const NAME_SEG = "[A-Za-z0-9][A-Za-z0-9_.-]*";
const RES_ID_SEG = "[A-Za-z0-9][A-Za-z0-9_.:-]*";
const VERSION_SEG = "[1-9][0-9]*(?:\\.[0-9]+)*";

const FORBIDDEN_SRN_CHARS = /[<>()[\]\s]/;

const SVC_RE = new RegExp(`^srn:svc:(${OWNER_SEG})$`);
const DOOR_RE = new RegExp(`^srn:door:(${OWNER_SEG})/(${NAME_SEG})$`);
const RES_RE = new RegExp(
  `^srn:res:(${OWNER_SEG})/(${NAME_SEG})(?:/(${RES_ID_SEG}(?:/${RES_ID_SEG})*))?$`,
);
const OBJ_RE = new RegExp(
  `^srn:obj:(${OWNER_SEG})/(${NAME_SEG})(?:#(${NAME_SEG}))?(?:@(${VERSION_SEG}))?$`,
);
const WIRE_RE = new RegExp(`^srn:wire:(${OWNER_SEG})/(${NAME_SEG})(?:@(${VERSION_SEG}))?$`);
const SECRET_RE = new RegExp(`^srn:secret:(${OWNER_SEG})/(${NAME_SEG})$`);
const FLAG_RE = new RegExp(`^srn:flag:(${OWNER_SEG})/(${NAME_SEG})$`);
const CONFIG_RE = new RegExp(`^srn:config:(${OWNER_SEG})/(${NAME_SEG})$`);

/** Parse a flat v1 SRN, returning null on any malformed, oversized, nested, or legacy scheme. */
export function parseSrn(input: string): ParsedSrn | null {
  if (typeof input !== "string" || input.length === 0 || input.length > V1_SRN_MAX_LENGTH) return null;
  if (FORBIDDEN_SRN_CHARS.test(input)) return null;

  let m = SVC_RE.exec(input);
  if (m) return { raw: input, kind: "svc", owner: m[1]!, service: m[1]! };

  m = DOOR_RE.exec(input);
  if (m) return { raw: input, kind: "door", owner: m[1]!, service: m[1]!, door: m[2]! };

  m = RES_RE.exec(input);
  if (m) {
    return {
      raw: input,
      kind: "res",
      owner: m[1]!,
      provider: m[1]!,
      resourceType: m[2]!,
      ...(m[3] !== undefined ? { resourceId: m[3] } : {}),
    };
  }

  m = OBJ_RE.exec(input);
  if (m) {
    return {
      raw: input,
      kind: "obj",
      owner: m[1]!,
      name: m[2]!,
      ...(m[3] !== undefined ? { state: m[3] } : {}),
      ...(m[4] !== undefined ? { version: m[4] } : {}),
    };
  }

  m = WIRE_RE.exec(input);
  if (m) {
    return {
      raw: input,
      kind: "wire",
      owner: m[1]!,
      name: m[2]!,
      ...(m[3] !== undefined ? { version: m[3] } : {}),
    };
  }

  m = SECRET_RE.exec(input);
  if (m) return { raw: input, kind: "secret", owner: m[1]!, name: m[2]! };

  m = FLAG_RE.exec(input);
  if (m) return { raw: input, kind: "flag", owner: m[1]!, name: m[2]! };

  m = CONFIG_RE.exec(input);
  if (m) return { raw: input, kind: "config", owner: m[1]!, name: m[2]! };

  return null;
}

export const parseV1Srn = parseSrn;

export function isValidSrn(input: string): boolean {
  return parseSrn(input) !== null;
}

export function isSrnKind<K extends V1SrnKind>(input: string, kind: K): boolean {
  const parsed = parseSrn(input);
  return parsed !== null && parsed.kind === kind;
}

export function srnKind(input: string): V1SrnKind | null {
  return parseSrn(input)?.kind ?? null;
}

export function srnOwner(input: string): string | null {
  return parseSrn(input)?.owner ?? null;
}

export function parseSrnOrThrow(input: string): ParsedSrn {
  const parsed = parseSrn(input);
  if (!parsed) throw new Error(`Invalid v1 SRN: ${input}`);
  return parsed;
}

/** Strip `#state` and `@ver` from an `srn:obj:...` SRN. */
export function baseObjectSrn(srn: string): string | null {
  const p = parseSrn(srn);
  if (!p || p.kind !== "obj") return null;
  return `srn:obj:${p.owner}/${p.name}`;
}

/** Strip `@ver` from an `srn:obj:...` or `srn:wire:...` SRN while preserving `#state`. */
export function stripSrnVersion(srn: string): string {
  const p = parseSrn(srn);
  if (!p) return srn;
  if (p.kind === "obj") {
    return `srn:obj:${p.owner}/${p.name}${p.state ? `#${p.state}` : ""}`;
  }
  if (p.kind === "wire") {
    return `srn:wire:${p.owner}/${p.name}`;
  }
  return srn;
}

export function objectStateOf(srn: string): string | undefined {
  const p = parseSrn(srn);
  return p && p.kind === "obj" ? p.state : undefined;
}

export function srnVersionOf(srn: string): string | undefined {
  const p = parseSrn(srn);
  if (!p) return undefined;
  return p.kind === "obj" || p.kind === "wire" ? p.version : undefined;
}

export function isQueueResSrn(srn: string): boolean {
  const p = parseSrn(srn);
  return p !== null && p.kind === "res" && p.resourceType === "queue" && p.resourceId !== undefined;
}

export function isCronResSrn(srn: string): boolean {
  const p = parseSrn(srn);
  return (
    p !== null &&
    p.kind === "res" &&
    (p.resourceType === "cron" || p.resourceType === "alarm") &&
    p.resourceId !== undefined
  );
}

export function isPublicWebResSrn(srn: string): boolean {
  const p = parseSrn(srn);
  return p !== null && p.kind === "res" && p.provider === "public-web";
}

export function isReadableKind(kind: V1SrnKind): kind is "secret" | "flag" | "config" {
  return kind === "secret" || kind === "flag" || kind === "config";
}

export function isAnchorSrn(srn: string): boolean {
  const p = parseSrn(srn);
  return p !== null && (p.kind === "secret" || p.kind === "res");
}

/** Concise human-facing display name for a node SRN. */
export function displayNameOfSrn(srn: string): string {
  const p = parseSrn(srn);
  if (!p) return srn;
  switch (p.kind) {
    case "svc":
      return p.service;
    case "door":
      return `${p.service}/${p.door}`;
    case "res":
      return p.resourceId ? `${p.provider}/${p.resourceType}/${p.resourceId}` : `${p.provider}/${p.resourceType}`;
    case "obj":
      return `${p.name}${p.state ? `#${p.state}` : ""}${p.version ? `@${p.version}` : ""}`;
    case "wire":
      return `${p.name}${p.version ? `@${p.version}` : ""}`;
    case "secret":
    case "flag":
    case "config":
      return `${p.owner}/${p.name}`;
  }
}

export const svcSrn = (service: string): string => `srn:svc:${service}`;
export const doorSrn = (service: string, door: string): string => `srn:door:${service}/${door}`;
export const resSrn = (provider: string, type: string, id?: string): string =>
  id ? `srn:res:${provider}/${type}/${id}` : `srn:res:${provider}/${type}`;
export const queueResSrn = (queueName: string, provider = "cloudflare"): string =>
  `srn:res:${provider}/queue/${queueName}`;
export const cronResSrn = (scheduleName: string, provider = "cloudflare"): string =>
  `srn:res:${provider}/cron/${scheduleName}`;
export const objSrn = (owner: string, name: string, state?: string, version?: string): string =>
  `srn:obj:${owner}/${name}${state ? `#${state}` : ""}${version ? `@${version}` : ""}`;
export const wireSrn = (owner: string, name: string, version?: string): string =>
  `srn:wire:${owner}/${name}${version ? `@${version}` : ""}`;
export const secretSrn = (owner: string, name: string): string => `srn:secret:${owner}/${name}`;
export const flagSrn = (owner: string, name: string): string => `srn:flag:${owner}/${name}`;
export const configSrn = (owner: string, name: string): string => `srn:config:${owner}/${name}`;
