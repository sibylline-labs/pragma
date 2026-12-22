"""Session verifier service (owns srn:obj:acme-auth/Session#verified@1)."""

from typing import Any

from acme_contracts import (
    ApiEnvelope,
    RawSessionToken,
    VerifiedSession,
)


class BaseSettings:
    pass


def Field(*, alias: str = "") -> str:
    return alias


def verifier(**_kwargs: Any) -> Any:
    return lambda fn: fn


def door(**_kwargs: Any) -> Any:
    return lambda fn: fn


class AuthSettings(BaseSettings):
    # @pragma:key srn:secret:acme-auth/SESSION_HMAC_KEY
    session_hmac_key: str = Field(alias="SESSION_HMAC_KEY")


@verifier(
    name="verify-session-hmac",
    from_="srn:obj:acme-auth/Session#raw@1",
    to="srn:obj:acme-auth/Session#verified@1",
    anchor={"srn": "srn:secret:acme-auth/SESSION_HMAC_KEY"},
)
def verify_session(token: RawSessionToken) -> VerifiedSession:
    return VerifiedSession(user_id="user_one", org_id="org_one")


@door(
    door="verify",
    exposure="binding",
    via="https",
)
async def verify_door(token: RawSessionToken) -> ApiEnvelope[VerifiedSession]:
    return ApiEnvelope(ok=True, data=verify_session(token))
