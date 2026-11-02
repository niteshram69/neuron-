"""Authentication boundaries for Neuron APIs.

The API owns resource authorization.  Clients never select an account by
posting a user identifier; a verified principal is resolved to a local user
record before any device or workout is accessed.

``development`` mode intentionally supports short-lived local identities in
the form ``Authorization: Bearer dev:<subject>``.  It exists only to keep the
offline POC usable before an OIDC tenant is provisioned.  ``oidc`` mode
validates JWT signatures against the configured JWKS endpoint.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import Settings, get_settings


_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class Principal:
    """A provider-authenticated identity, before it is mapped to ``User``."""

    subject: str
    provider: str


def _unauthorized(detail: str = "A valid bearer token is required.") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _validate_subject(value: object) -> str:
    if not isinstance(value, str):
        raise _unauthorized("Token subject is invalid.")
    subject = value.strip()
    if not subject or len(subject) > 400 or any(ord(character) < 32 for character in subject):
        raise _unauthorized("Token subject is invalid.")
    return subject


def _development_principal(token: str) -> Principal:
    prefix = "dev:"
    if not token.startswith(prefix):
        raise _unauthorized("Development tokens must use the form 'dev:<subject>'.")
    subject = _validate_subject(token.removeprefix(prefix))
    return Principal(subject=f"development|{subject}", provider="development")


def _oidc_principal(token: str, settings: Settings) -> Principal:
    """Validate an OIDC access token lazily so local development has no crypto dependency.

    PyJWT is declared as a runtime dependency.  The lazy import keeps a
    development-only local API straightforward to run while refusing to start
    an OIDC request without signature validation support.
    """

    try:
        import jwt
        from jwt import PyJWKClient
    except ImportError as error:  # pragma: no cover - depends on deployment packaging
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OIDC validation support is not installed.",
        ) from error

    assert settings.oidc_jwks_url is not None
    assert settings.oidc_issuer is not None
    assert settings.oidc_audience is not None

    try:
        signing_key = PyJWKClient(settings.oidc_jwks_url).get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=settings.oidc_algorithm_list,
            audience=settings.oidc_audience,
            issuer=settings.oidc_issuer,
            options={"require": ["exp", "iat", "sub"]},
        )
    except jwt.PyJWTError as error:
        raise _unauthorized("OIDC token verification failed.") from error

    subject = _validate_subject(claims.get("sub"))
    # The issuer forms part of the durable local subject.  A subject is only
    # unique within its issuer, so omitting it would permit account collisions.
    identity = f"{settings.oidc_issuer}|{subject}"
    if len(identity) > 512:
        raise _unauthorized("Token subject is too long.")
    return Principal(subject=identity, provider="oidc")


def get_optional_principal(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    settings: Settings = Depends(get_settings),
) -> Principal | None:
    """Return a verified principal when a bearer token was supplied.

    A missing credential is handled by the route: only the narrowly-scoped
    development compatibility path may proceed without one.  An invalid token
    never falls through to that compatibility path.
    """

    if credentials is None:
        return None
    if credentials.scheme.lower() != "bearer":
        raise _unauthorized()
    if settings.auth_mode == "development":
        return _development_principal(credentials.credentials)
    return _oidc_principal(credentials.credentials, settings)


def legacy_development_principal(legacy_user_id: str, settings: Settings) -> Principal:
    """Create an identity for the pre-auth POC only when explicitly allowed."""

    if settings.auth_mode != "development" or not settings.allow_legacy_anonymous_dev:
        raise _unauthorized()
    return Principal(
        subject=f"development|{_validate_subject(legacy_user_id)}",
        provider="development",
    )


def require_principal(principal: Principal | None = Depends(get_optional_principal)) -> Principal:
    if principal is None:
        raise _unauthorized()
    return principal
