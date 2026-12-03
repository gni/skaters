import re
from os import environ
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AwareDatetime, EmailStr, Field, SecretStr, model_validator
from pydantic_settings import SettingsConfigDict

from app.database_settings import DatabaseSettings
from app.shared.client_version import validate_client_version_policy

env_path = Path(__file__).resolve().parent.parent / ".env"


class Settings(DatabaseSettings):
    project_name: str = "Skater API"
    api_docs_enabled: bool = False
    min_client_version: str | None = None
    recommended_client_version: str | None = None
    live_location_enabled: bool = True
    meetups_enabled: bool = True
    guardian_pairing_enabled: bool = True
    public_registration_enabled: bool = True
    youth_registration_enabled: bool = True
    admin_api_enabled: bool = True
    skaters_service_surface: Literal["public", "private"] = "public"
    secret_key: str
    require_strong_signing_keys: bool = False
    previous_secret_key: SecretStr | None = None
    previous_secret_key_expires_at: AwareDatetime | None = None
    algorithm: Literal["HS256", "HS384", "HS512"] = "HS256"
    access_token_expire_minutes: int = Field(30, gt=0, le=60)
    access_token_cookie_name: str = "skater_access_token"
    cookie_secure: bool = False
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3000"])
    valhalla_route_url: str = "https://valhalla1.openstreetmap.de/route"
    require_local_routing: bool = False
    require_private_map_tls: bool = False
    rate_limit_times: int = Field(100, gt=0)
    rate_limit_seconds: int = Field(60, gt=0)
    verification_smtp_host: str | None = None
    verification_smtp_port: int = Field(465, ge=1, le=65535)
    verification_smtp_from: EmailStr | None = None
    verification_smtp_username: str | None = None
    verification_smtp_password: SecretStr | None = None

    @model_validator(mode="after")
    def validate_security_settings(self):
        self.min_client_version = self.min_client_version or None
        self.recommended_client_version = self.recommended_client_version or None
        validate_client_version_policy(self.min_client_version, self.recommended_client_version)
        if self.skaters_service_surface == "private":
            if not self.admin_api_enabled or not self.cookie_secure or self.cookie_samesite != "strict":
                raise ValueError("Private service requires administrative access, secure cookies and SameSite=Strict")
        if self.require_private_map_tls:
            if not self.require_local_routing or self.valhalla_route_url != "https://maps-routing:8002/route":
                raise ValueError("Private map TLS requires authenticated local HTTPS routing")
        elif self.require_local_routing and self.valhalla_route_url != "http://maps-routing:8002/route":
            raise ValueError("Self-hosted routing requires the internal maps-routing endpoint")
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("SameSite=None requires secure cookies")
        for origin in self.cors_origins:
            try:
                parsed = urlsplit(origin)
                port = parsed.port
            except ValueError:
                raise ValueError(
                    "CORS_ORIGINS must contain valid HTTP(S) origins"
                ) from None
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path
                or parsed.query
                or parsed.fragment
                or origin != f"{parsed.scheme}://{parsed.netloc}"
                or any(
                    character.isspace() or ord(character) < 32 for character in origin
                )
                or any(character in parsed.netloc for character in "\\%*")
                or parsed.netloc.endswith(":")
                or port == 0
            ):
                raise ValueError(
                    "CORS_ORIGINS must contain explicit HTTP(S) origins without paths or credentials"
                )
        minimum_key_bytes = {"HS256": 32, "HS384": 48, "HS512": 64}[self.algorithm]
        if self.require_strong_signing_keys:
            signing_keys = [self.secret_key]
            if self.previous_secret_key is not None:
                signing_keys.append(self.previous_secret_key.get_secret_value())
            for signing_key in signing_keys:
                if (
                    not re.fullmatch(r"(?:[0-9a-f]{2}){32,}", signing_key)
                    or len(set(signing_key)) < 8
                ):
                    raise ValueError(
                        "Signing keys must be generated from at least 32 cryptographically random bytes and encoded as lowercase hexadecimal"
                    )
        if (self.previous_secret_key is None) != (
            self.previous_secret_key_expires_at is None
        ):
            raise ValueError(
                "Set both PREVIOUS_SECRET_KEY and PREVIOUS_SECRET_KEY_EXPIRES_AT for rotation"
            )
        if self.previous_secret_key is not None:
            previous = self.previous_secret_key.get_secret_value()
            if (
                previous == self.secret_key
                or len(previous.encode()) < minimum_key_bytes
            ):
                raise ValueError(
                    "The previous signing key must be distinct and meet the algorithm minimum length"
                )
        if self.cookie_secure:
            key = self.secret_key.encode()
            if len(key) < minimum_key_bytes:
                raise ValueError(
                    f"Secure deployments using {self.algorithm} require a signing secret of at least {minimum_key_bytes} bytes"
                )
            if len(set(key)) < 8 or self.secret_key.strip().casefold().startswith(
                (
                    "change-me",
                    "changeme",
                    "replace-me",
                    "replace-with",
                    "your-secret-key",
                )
            ):
                raise ValueError(
                    "Secure deployments require a randomly generated signing secret"
                )
        return self

    @property
    def session_cookie_name(self) -> str:
        if self.skaters_service_surface == "private":
            return "__Host-skaters_console_session"
        name = self.access_token_cookie_name
        return (
            f"__Host-{name}"
            if self.cookie_secure and not name.startswith("__Host-")
            else name
        )

    model_config = SettingsConfigDict(
        env_file=env_path,
        env_file_encoding="utf-8",
        hide_input_in_errors=True,
        case_sensitive=False,
        extra="ignore",
    )


settings = Settings()


def development_bootstrap_enabled() -> bool:
    return environ.get("SKATERS_DEV_BOOTSTRAP") == "1"


def development_account_credentials() -> tuple[str, str]:
    return environ.get("DEV_ACCOUNT_EMAIL", ""), environ.get("DEV_ACCOUNT_PASSWORD", "")


def email_queue_enabled() -> bool:
    return environ.get("SKATERS_EMAIL_QUEUE_ENABLED") == "1"


def external_maintenance_enabled() -> bool:
    return environ.get("SKATERS_MAINTENANCE_EXTERNAL") == "1"


def email_delivery_mode() -> bool | None:
    if email_queue_enabled():
        return True
    if environ.get("SKATERS_ALLOW_NONDURABLE_EMAIL") == "1":
        return False
    return None


def shared_auth_limits_enabled(*, cookie_secure: bool) -> bool:
    mode = environ.get("SKATERS_SHARED_AUTH_LIMITS", "1" if cookie_secure else "0")
    if cookie_secure and mode != "1":
        raise ValueError("Secure-cookie deployments require shared security rate limits")
    if mode not in {"0", "1"}:
        raise ValueError("SKATERS_SHARED_AUTH_LIMITS must be 0 or 1")
    return mode == "1"


def email_queue_key() -> str:
    key = environ.get("SKATERS_EMAIL_QUEUE_KEY", "")
    if not re.fullmatch("[0-9a-f]{64}", key) or key == environ.get("SKATERS_REDIS_PASSWORD"):
        raise ValueError("Invalid reset delivery encryption configuration")
    return key


def admin_mfa_key(name: str = "SKATERS_ADMIN_MFA_KEY") -> str:
    if name not in {"SKATERS_ADMIN_MFA_KEY", "SKATERS_PREVIOUS_ADMIN_MFA_KEY"}:
        raise ValueError("Unknown MFA key configuration")
    return environ.get(name, "")


def other_application_secrets() -> tuple[str, str, str]:
    return (
        settings.secret_key,
        environ.get("SKATERS_EMAIL_QUEUE_KEY", ""),
        environ.get("SKATERS_REDIS_PASSWORD", ""),
    )


def redis_password() -> str:
    password = environ.get("SKATERS_REDIS_PASSWORD", "")
    if not re.fullmatch("[0-9a-f]{64}", password):
        raise ValueError("Invalid Redis configuration")
    return password


def positive_environment_int(name: str, default: str) -> int:
    try:
        value = int(environ.get(name, default))
        if value > 0:
            return value
    except ValueError:
        pass
    raise ValueError(f"{name} must be a positive integer")
