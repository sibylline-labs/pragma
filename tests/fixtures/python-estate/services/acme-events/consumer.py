"""Async queue consumer door for verified billing webhook events."""

from typing import Any

from acme_contracts import VerifiedWebhookEvent


def queue_door(**_kwargs: Any) -> Any:
    return lambda fn: fn


@queue_door(
    door="srn:door:acme-events/ingest",
    from_="srn:res:cloudflare/queue/billing-events",
    envelope="srn:wire:acme-events/QueueEnvelope@1",
)
async def consume_billing_event(event: VerifiedWebhookEvent) -> None:
    return None
