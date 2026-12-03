from pathlib import Path

from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url


class DatabaseSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parent.parent / ".env",
        extra="ignore",
        hide_input_in_errors=True,
    )

    database_url: str
    database_password: SecretStr | None = None
    require_postgresql: bool = False
    require_postgres_tls_verify_full: bool = False
    require_mounted_sqlite: bool = False

    @property
    def sqlalchemy_url(self):
        url = make_url(self.database_url)
        if (
            url.get_backend_name() == "postgresql"
            and self.database_password is not None
        ):
            url = url.set(password=self.database_password.get_secret_value())
        return url

    @model_validator(mode="after")
    def validate_database_settings(self):
        if self.require_postgres_tls_verify_full:
            url = self.sqlalchemy_url
            root_cert = url.query.get("sslrootcert")
            if (
                url.drivername != "postgresql+psycopg"
                or url.query.get("sslmode") != "verify-full"
                or not isinstance(root_cert, str)
                or not root_cert.strip()
            ):
                raise ValueError(
                    "Verified PostgreSQL TLS requires psycopg, sslmode=verify-full, and sslrootcert"
                )
        if self.require_postgresql:
            url = self.sqlalchemy_url
            if url.drivername != "postgresql+psycopg" or not all(
                (url.host, url.database, url.username, url.password)
            ):
                raise ValueError(
                    "This deployment requires a PostgreSQL connection using Psycopg with a host, database, username, and password."
                )
        if self.require_mounted_sqlite:
            url = make_url(self.database_url)
            if url.get_backend_name() == "sqlite":
                database = Path(url.database or "")
                if (
                    url.query
                    or not database.is_absolute()
                    or not database.resolve().is_relative_to(Path("/data"))
                    or not database.is_file()
                ):
                    raise ValueError(
                        "Production SQLite requires an existing database file under /data. "
                        "Set DATABASE_URL to an absolute SQLite file URL, such as sqlite:////data/skater.db."
                    )
        return self
