from functools import lru_cache
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


DEVELOPMENT_SYNC_CHECKPOINT_SECRET = "neuron-development-sync-checkpoint-secret-not-for-production-v1"


class Settings(BaseSettings):
    app_name: str = "Neuron API"
    environment: str = "development"
    database_url: str = "sqlite:///./neuron.db"
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    # Authentication is deliberately explicit. Development tokens make the
    # Android and web proof of concept runnable without an identity provider;
    # non-development deployments must validate OIDC JWTs instead.
    auth_mode: Literal["development", "oidc"] = "development"
    allow_legacy_anonymous_dev: bool = True
    oidc_issuer: str | None = None
    oidc_audience: str | None = None
    oidc_jwks_url: str | None = None
    oidc_algorithms: str = "RS256"
    # A stable local default keeps development checkpoints resumable across a
    # restart. Production/staging must replace it with deployment secret data.
    sync_checkpoint_secret: str = Field(
        default=DEVELOPMENT_SYNC_CHECKPOINT_SECRET,
        min_length=32,
    )

    model_config = SettingsConfigDict(
        env_file="../.env",
        env_prefix="NEURON_",
        case_sensitive=False,
    )

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def oidc_algorithm_list(self) -> list[str]:
        return [algorithm.strip() for algorithm in self.oidc_algorithms.split(",") if algorithm.strip()]

    @model_validator(mode="after")
    def validate_auth_configuration(self) -> "Settings":
        environment = self.environment.lower()
        if environment in {"production", "staging"} and self.auth_mode != "oidc":
            raise ValueError("production and staging require NEURON_AUTH_MODE=oidc")
        if not self.sync_checkpoint_secret.strip():
            raise ValueError("NEURON_SYNC_CHECKPOINT_SECRET cannot be blank")
        if environment in {"production", "staging"} and (
            self.sync_checkpoint_secret == DEVELOPMENT_SYNC_CHECKPOINT_SECRET
        ):
            raise ValueError(
                "production and staging require a unique NEURON_SYNC_CHECKPOINT_SECRET"
            )

        if self.auth_mode == "oidc":
            missing = [
                name
                for name, value in {
                    "NEURON_OIDC_ISSUER": self.oidc_issuer,
                    "NEURON_OIDC_AUDIENCE": self.oidc_audience,
                    "NEURON_OIDC_JWKS_URL": self.oidc_jwks_url,
                }.items()
                if not value
            ]
            if missing:
                raise ValueError(f"OIDC mode requires: {', '.join(missing)}")
            if self.allow_legacy_anonymous_dev:
                raise ValueError(
                    "NEURON_ALLOW_LEGACY_ANONYMOUS_DEV must be false when OIDC is enabled"
                )

        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
