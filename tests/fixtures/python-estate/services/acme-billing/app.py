"""FastAPI billing API door with Annotated Depends and derived_from TAX_REGION."""

from typing import Annotated, Any, Callable

from acme_contracts import (
    ApiEnvelope,
    IssuedInvoice,
    RawSessionToken,
    VerifiedSession,
)


class BaseSettings:
    pass


class BackgroundTasks:
    pass


def Field(*, alias: str = "") -> str:
    return alias


def Depends(dep: Callable[..., Any]) -> Any:
    return dep


class APIRouter:
    def post(self, path: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        return lambda fn: fn


def door(**_kwargs: Any) -> Any:
    return lambda fn: fn


class BillingSettings(BaseSettings):
    # @pragma:key srn:config:acme-billing/TAX_REGION
    tax_region: str = Field(alias="TAX_REGION")


def require_session(token: RawSessionToken) -> VerifiedSession:
    raise NotImplementedError


router = APIRouter()


@router.post("/invoices")
@door(
    door="srn:door:acme-billing/create-invoice",
    exposure="public",
    via="https",
    guards=["srn:flag:acme-billing/INVOICING_ENABLED"],
    impact_floor="U1",
)
async def create_invoice(
    session: Annotated[VerifiedSession, Depends(require_session)],
    background: BackgroundTasks,
) -> ApiEnvelope[IssuedInvoice]:
    return ApiEnvelope(ok=True, data=IssuedInvoice(invoice_id="inv_one", amount_cents=2500))
