/**
 * Surface Resource Name (SRN) grammar, normalization, and kind projection.
 */

export const SRN_BRANCHES = [
  "^srn:resource:[a-z0-9][a-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)+$",
  "^srn:contract:[a-z0-9][a-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)+$",
  "^srn:service:[a-z0-9][a-z0-9_.-]*$",
  "^srn:event:[a-z0-9][a-z0-9_.-]*/[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*){0,2}(@[1-9][0-9]*)?$",
  "^srn:entrypoint:[a-z0-9][a-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$",
  "^srn:(flag|dynamic_config|pint_scope|sri_resource|chain_address|config):.+$",
] as const;

const SRN_RE = new RegExp(SRN_BRANCHES.join("|"));

export function isSrn(value: string): boolean {
  return SRN_RE.test(value);
}

const PREFIX_TO_KIND: Readonly<Record<string, string>> = {
  service: "service",
  flag: "flag",
  dynamic_config: "dynamic_config",
  contract: "contract",
  pint_scope: "pint_scope",
  sri_resource: "sri_resource",
  chain_address: "chain_address",
  resource: "resource",
  config: "config_key",
  event: "event",
  entrypoint: "entrypoint",
};

export function kindFromSrn(srn: string): string | null {
  if (!srn.startsWith("srn:")) return null;
  const secondColon = srn.indexOf(":", 4);
  if (secondColon <= 4) return null;
  const prefix = srn.slice(4, secondColon);
  return Object.hasOwn(PREFIX_TO_KIND, prefix) ? PREFIX_TO_KIND[prefix]! : null;
}

export const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9_.-]*$/;
export const OBJECT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
export const OBJECT_SRN_RE = /^srn:contract:([a-z0-9][a-z0-9_.-]*)\/object\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/;
export const INVARIANT_SRN_RE =
  /^srn:contract:([a-z0-9][a-z0-9_.-]*)\/invariant\/([A-Za-z0-9][A-Za-z0-9_.-]*)\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/;
/** An event name: one to three dot-separated segments (`ask`, `member.left`, `billing.invoice.paid`). */
export const EVENT_NAME_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,2}$/;
export const EVENT_SRN_RE = /^srn:contract:([a-z0-9][a-z0-9_.-]*)\/event\/([^/]+)$/;
export const QUEUE_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
export const QUEUE_SRN_PREFIX = "srn:resource:cloudflare/queue/";
/** A message kind: an event name (one to three segments) and an optional `@<major>`. */
export const MESSAGE_KIND_RE = /^([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){0,2})(?:@([1-9][0-9]*))?$/;

export const serviceSrn = (name: string): string => `srn:service:${name}`;
export const configKeySrn = (service: string, key: string): string => `srn:config:${service}/${key}`;
export const eventSrn = (owner: string, name: string): string => `srn:contract:${owner}/event/${name}`;
export const objectSrn = (owner: string, name: string): string => `srn:contract:${owner}/object/${name}`;
export const invariantSrn = (owner: string, object: string, name: string): string =>
  `srn:contract:${owner}/invariant/${object}/${name}`;
export const queueSrn = (name: string): string => `${QUEUE_SRN_PREFIX}${name}`;
/** An `event` node SRN: `srn:event:<owner>/<kind>`, the kind keeping its `@<major>`. */
export const eventNodeSrn = (owner: string, kind: string): string => `srn:event:${owner}/${kind}`;

/** A bus is a service: a bare service name or a `srn:service:` SRN, normalized to the SRN. */
export function normalizeServiceSrn(raw: string): string | null {
  if (raw.startsWith("srn:service:")) return SERVICE_NAME_RE.test(raw.slice("srn:service:".length)) ? raw : null;
  return SERVICE_NAME_RE.test(raw) ? serviceSrn(raw) : null;
}

export function normalizeQueueSrn(raw: string): string | null {
  if (raw.startsWith("srn:")) {
    if (!raw.startsWith(QUEUE_SRN_PREFIX)) return null;
    const name = raw.slice(QUEUE_SRN_PREFIX.length);
    return QUEUE_NAME_RE.test(name) ? raw : null;
  }
  return QUEUE_NAME_RE.test(raw) ? queueSrn(raw) : null;
}

export function parseMessageKind(raw: string): { name: string; version: string | null } | null {
  const m = MESSAGE_KIND_RE.exec(raw);
  return m === null ? null : { name: m[1]!, version: m[2] ?? null };
}

export function parseConfigKeySrn(id: string): readonly [string, string] | undefined {
  if (!id.startsWith("srn:config:")) return undefined;
  const rest = id.slice("srn:config:".length);
  const slash = rest.indexOf("/");
  return slash > 0 && slash < rest.length - 1 ? [rest.slice(0, slash), rest.slice(slash + 1)] : undefined;
}
