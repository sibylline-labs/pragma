/**
 * Event-flow value types shared by the pragma families, the descriptor reader and the
 * graph. Pure types.
 */

/** What a consumer does with an event: run a handler, store it, or pass it on. */
export const EVENT_ROLES = ["handle", "archive", "relay"] as const;
export type EventConsumerRole = (typeof EVENT_ROLES)[number];

export function isEventRole(v: unknown): v is EventConsumerRole {
  return typeof v === "string" && (EVENT_ROLES as readonly string[]).includes(v);
}

/** Where events travel: a queue SRN or a service SRN (a bus). */
export type FlowTransport = { readonly queue: string } | { readonly service: string };
