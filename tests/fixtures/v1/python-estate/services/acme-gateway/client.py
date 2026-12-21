"""Typed Python callers for acme-auth and acme-billing."""

from typing import Any, Protocol
import httpx

from acme_contracts import (
    ApiEnvelope,
    IssuedInvoice,
    RawSessionToken,
    VerifiedSession,
)


class BaseSettings:
    pass


def Field(*, alias: str = "") -> str:
    return alias


def client(**_kwargs: Any) -> Any:
    return lambda fn: fn


def define_client(**_kwargs: Any) -> Any:
    return lambda fn: fn


class GatewaySettings(BaseSettings):
    # @pragma:key srn:config:acme-billing/TAX_REGION
    tax_region: str = Field(alias="TAX_REGION")


@define_client(to="srn:door:acme-auth/verify", via="https")
async def call_auth_verify(token: RawSessionToken) -> ApiEnvelope[VerifiedSession]:
    async with httpx.AsyncClient() as http:
        resp = await http.post("https://auth.example.com/verify", json={"token": str(token)})
        return ApiEnvelope[VerifiedSession].model_validate(resp.json())


class BillingClient(Protocol):
    @client(
        to="srn:door:acme-billing/create-invoice",
        via="https",
        guards=["srn:flag:acme-gateway/BILLING_CALL_ENABLED"],
    )
    async def create_invoice(self, session: VerifiedSession) -> ApiEnvelope[IssuedInvoice]: ...
