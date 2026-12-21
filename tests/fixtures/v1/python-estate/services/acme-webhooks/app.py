"""Delegated HMAC webhook ingress and queue producer."""

from typing import Any, Callable

from acme_contracts import (
    RawWebhookPayload,
    VerifiedWebhookEvent,
)


class BaseSettings:
    pass


def Field(*, alias: str = "") -> str:
    return alias


class APIRouter:
    def post(self, path: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        return lambda fn: fn


def door(**_kwargs: Any) -> Any:
    return lambda fn: fn


def verifier(**_kwargs: Any) -> Any:
    return lambda fn: fn


def queue_client(**_kwargs: Any) -> Any:
    return lambda fn: fn


class WebhookSettings(BaseSettings):
    # @pragma:key srn:secret:acme-webhooks/WEBHOOK_HMAC_SECRET
    webhook_hmac_secret: str = Field(alias="WEBHOOK_HMAC_SECRET")


@verifier(
    name="verify-webhook-hmac",
    from_="srn:obj:acme-webhooks/WebhookEvent#raw@1",
    to="srn:obj:acme-webhooks/WebhookEvent#verified@1",
    anchor={"srn": "srn:secret:acme-webhooks/WEBHOOK_HMAC_SECRET"},
)
def verify_webhook(payload: RawWebhookPayload) -> VerifiedWebhookEvent:
    return VerifiedWebhookEvent(event_id="evt_one", kind="invoice.paid")


events_queue: Any = None


@queue_client(
    to="srn:res:cloudflare/queue/billing-events",
    envelope="srn:wire:acme-events/QueueEnvelope@1",
)
async def publish_billing_event(event: VerifiedWebhookEvent) -> None:
    events_queue.send({"event_id": event.event_id})


router = APIRouter()


@router.post("/webhooks/billing")
@door(
    door="srn:door:acme-webhooks/ingress",
    exposure="webhook",
    via="https",
)
async def handle_webhook(payload: RawWebhookPayload) -> None:
    verified = verify_webhook(payload)
    await publish_billing_event(verified)
