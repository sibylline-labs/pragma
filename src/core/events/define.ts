/**
 * Typed identity helpers for the declarative descriptor convention. Calling them is
 * optional (any function with the same name is read the same way); they exist so a
 * TypeScript codebase gets the kinds as literal types. They do nothing at run time.
 */

export type EventFlowRole = "handle" | "archive" | "relay";

export type EventProducerDescriptor<K extends string = string> =
  | { readonly queue: string; readonly emits: readonly K[] }
  | { readonly to: string; readonly emits: readonly K[] };

export type EventConsumerDescriptor<K extends string = string> = (
  | { readonly queue: string; readonly dead_letter_queue?: string }
  | { readonly from: string }
) & {
  readonly consumes: readonly K[];
  readonly subjects?: readonly string[];
  readonly role?: EventFlowRole;
};

export function defineEventProducer<const K extends string>(d: EventProducerDescriptor<K>): EventProducerDescriptor<K> {
  return d;
}

export function defineEventConsumer<const K extends string>(d: EventConsumerDescriptor<K>): EventConsumerDescriptor<K> {
  return d;
}
