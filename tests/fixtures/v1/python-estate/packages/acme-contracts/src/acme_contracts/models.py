"""Clean MIT OSS Pydantic contract definitions for pragma 1.0.0-alpha1 Python parity."""

from typing import Any, Generic, NewType, TypeVar

T = TypeVar("T")


class BaseModel:
    def __init__(self, **kwargs: Any) -> None:
        pass


def define_object(**_kwargs: Any) -> Any:
    return _kwargs


def define_envelope(**_kwargs: Any) -> Any:
    return _kwargs


SessionObj = define_object(
    id="srn:obj:acme-auth/Session",
    states={
        "raw": "entry",
        "verified": {"kind": "minted", "owner": "acme-auth"},
    },
    order=["raw", "verified"],
    alias="User Session",
)

InvoiceObj = define_object(
    id="srn:obj:acme-billing/Invoice",
    states={
        "issued": {"kind": "minted", "owner": "acme-billing", "terminal": True},
    },
    derived_from=["srn:config:acme-billing/TAX_REGION"],
)

WebhookObj = define_object(
    id="srn:obj:acme-webhooks/WebhookEvent",
    states={
        "raw": "entry",
        "verified": {"kind": "minted", "owner": "acme-webhooks"},
    },
    order=["raw", "verified"],
)

ApiEnvelopeDef = define_envelope(
    id="srn:wire:acme-billing/ApiEnvelope@1",
    refusals=[
        {"code": "unauthorized", "retryable": False},
        {"code": "rate_limited", "retryable": True},
    ],
)

QueueEnvelopeDef = define_envelope(
    id="srn:wire:acme-events/QueueEnvelope@1",
)


# @pragma:obj srn:obj:acme-auth/Session#raw@1 (entry)
RawSessionToken = NewType("RawSessionToken", str)


# @pragma:obj srn:obj:acme-auth/Session#verified@1 (minted: acme-auth)
class VerifiedSession(BaseModel):
    user_id: str
    org_id: str


# @pragma:obj srn:obj:acme-billing/Invoice#issued@1 (minted: acme-billing, terminal)
class IssuedInvoice(BaseModel):
    invoice_id: str
    amount_cents: int


# @pragma:obj srn:obj:acme-webhooks/WebhookEvent#raw@1 (entry)
class RawWebhookPayload(BaseModel):
    body: str
    signature: str


# @pragma:obj srn:obj:acme-webhooks/WebhookEvent#verified@1 (minted: acme-webhooks)
class VerifiedWebhookEvent(BaseModel):
    event_id: str
    kind: str


# @pragma:wire srn:wire:acme-billing/ApiEnvelope@1
class ApiEnvelope(BaseModel, Generic[T]):
    ok: bool
    data: T | None = None
    error_code: str | None = None


# @pragma:wire srn:wire:acme-events/QueueEnvelope@1
class QueueEnvelope(BaseModel, Generic[T]):
    event_id: str
    payload: T
