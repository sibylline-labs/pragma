"""Clean OSS Python FastAPI + Pydantic fixture for pragma 1.0.0-alpha1."""

from typing import Annotated, Any, Callable, Generic, NewType, Protocol, TypeVar


class BaseModel:
    def __init__(self, **kwargs: Any) -> None:
        pass


class BaseSettings:
    pass


def Field(*, alias: str = "") -> str:
    return alias


def Depends(dependency: Callable[..., Any]) -> Any:
    return dependency


class APIRouter:
    def post(self, path: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        return lambda fn: fn


def verifier(**_kwargs: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    return lambda fn: fn


def door(**_kwargs: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    return lambda fn: fn


def client(**_kwargs: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    return lambda fn: fn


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


T = TypeVar("T")


# @pragma:wire srn:wire:acme-billing/ApiEnvelope@1
class ApiEnvelope(BaseModel, Generic[T]):
    ok: bool
    data: T | None = None
    error_code: str | None = None


class BillingSettings(BaseSettings):
    # @pragma:key srn:secret:acme-auth/SESSION_HMAC_KEY
    session_hmac_key: str = Field(alias="SESSION_HMAC_KEY")

    # @pragma:key srn:config:acme-billing/TAX_REGION
    tax_region: str = Field(alias="TAX_REGION")


def require_session(token: RawSessionToken) -> VerifiedSession:
    raise NotImplementedError


router = APIRouter()


@verifier(
    name="verify-fastapi-session",
    from_="srn:obj:acme-auth/Session#raw@1",
    to="srn:obj:acme-auth/Session#verified@1",
    anchor={"srn": "srn:secret:acme-auth/SESSION_HMAC_KEY"},
)
def verify_session(token: RawSessionToken) -> VerifiedSession:
    return VerifiedSession(user_id="u1", org_id="o1")


@router.post("/invoices")
@door(
    door="srn:door:acme-billing/create-invoice",
    exposure="public",
    via="https",
    guards=["srn:flag:acme-billing/INVOICING_ENABLED"],
)
async def create_invoice(
    session: Annotated[VerifiedSession, Depends(require_session)],
) -> ApiEnvelope[IssuedInvoice]:
    return ApiEnvelope(ok=True, data=IssuedInvoice(invoice_id="inv_1", amount_cents=100))


class BillingClient(Protocol):
    @client(to="srn:door:acme-billing/create-invoice", via="https")
    async def create_invoice(self, session: VerifiedSession) -> ApiEnvelope[IssuedInvoice]: ...
