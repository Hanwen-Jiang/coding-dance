"""Runtime settings. Importing the service never starts a server or contacts a provider."""

import os
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True, slots=True)
class Settings:
    dsn: str = field(repr=False)
    root: Path = Path(__file__).resolve().parents[3]
    runtime_role: str = ""
    host: str = "127.0.0.1"
    http_port: int = 8810
    grpc_port: int = 8811
    token: str = field(default="", repr=False)
    metrics_token: str = field(default="", repr=False)
    tls_cert: str = ""
    tls_key: str = field(default="", repr=False)
    allow_plaintext: bool = False
    model_base: str = ""
    model: str = ""
    model_key: str = field(default="", repr=False)
    preview_metered: bool = False
    model_access_id: str = field(default="", repr=False)
    model_access_secret: str = field(default="", repr=False)
    model_timeout: float = 5.5
    model_concurrency: int = 8
    brokers: str = ""
    kafka_ca: str = ""
    kafka_tls: bool = False
    topic: str = "codingdance.learning.v1"
    group: str = "step-curriculum-v1"
    retention_days: int = 30

    def __post_init__(self):
        if not self.dsn.startswith(("postgres://", "postgresql://")):
            raise ValueError("STEP_DATABASE_URL must reference PostgreSQL")
        if self.host not in ("127.0.0.1", "localhost") and len(self.token) < 24:
            raise ValueError(
                "Set a private STEP_SERVICE_TOKEN (24+ characters) before binding a shared interface"
            )
        if self.metrics_token and len(self.metrics_token) < 24:
            raise ValueError("STEP_METRICS_TOKEN must be at least 24 characters")
        if bool(self.tls_cert) != bool(self.tls_key):
            raise ValueError("Set both STEP_TLS_CERT_FILE and STEP_TLS_KEY_FILE, or neither")
        if self.host not in ("127.0.0.1", "localhost") and not (self.tls_cert or self.allow_plaintext):
            raise ValueError("Shared listeners need a TLS certificate and key")
        if self.kafka_ca and not self.kafka_tls:
            raise ValueError("Set STEP_KAFKA_TLS=1 when supplying a broker CA")
        if not 0 < self.model_timeout <= 7 or not 1 <= self.model_concurrency <= 64:
            raise ValueError("Invalid model time or concurrency budget")
        if not 1 <= self.retention_days <= 365:
            raise ValueError("STEP_RETENTION_DAYS must be in 1..365")
        if bool(self.model_base) != bool(self.model):
            raise ValueError("Set both STEP_MODEL_BASE_URL and STEP_MODEL, or neither")
        if self.preview_metered:
            if (
                self.model_base != "https://step-model-preview.codingdance.cn/v1"
                or self.model != "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
                or not (self.model_access_id and self.model_access_secret and self.model_key)
            ):
                raise ValueError("Metered preview requires its dedicated provider and service identity")
        elif self.model_access_id or self.model_access_secret:
            raise ValueError("Preview credentials cannot be used with a different provider")
        if self.model_base:
            url = urlsplit(self.model_base)
            if not url.hostname or url.username or url.password or url.query or url.fragment:
                raise ValueError("Invalid STEP_MODEL_BASE_URL")
            if url.scheme != "https" and not (
                url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
            ):
                raise ValueError("Model providers need HTTPS except for loopback fixtures")

    @classmethod
    def from_env(cls):
        get = os.environ.get
        return cls(
            dsn=get("STEP_DATABASE_URL") or get("DATABASE_URL", ""),
            root=Path(get("STEP_REPO_ROOT", Path(__file__).resolve().parents[3])),
            runtime_role=get("STEP_RUNTIME_DB_ROLE", "").strip(),
            host=get("STEP_HOST", "127.0.0.1"),
            http_port=int(get("STEP_HTTP_PORT", "8810")),
            grpc_port=int(get("STEP_GRPC_PORT", "8811")),
            token=get("STEP_SERVICE_TOKEN", ""),
            metrics_token=get("STEP_METRICS_TOKEN", ""),
            tls_cert=get("STEP_TLS_CERT_FILE", ""),
            tls_key=get("STEP_TLS_KEY_FILE", ""),
            allow_plaintext=get("STEP_ALLOW_PLAINTEXT") == "1",
            kafka_tls=get("STEP_KAFKA_TLS") == "1",
            kafka_ca=get("STEP_KAFKA_CA_FILE", ""),
            model_base=get("STEP_MODEL_BASE_URL", "").rstrip("/"),
            model=get("STEP_MODEL", ""),
            model_key=get("STEP_MODEL_KEY", ""),
            preview_metered=get("STEP_PREVIEW_METERED") == "1",
            model_access_id=get("STEP_MODEL_ACCESS_ID", ""),
            model_access_secret=get("STEP_MODEL_ACCESS_SECRET", ""),
            model_timeout=float(get("STEP_MODEL_TIMEOUT", "5.5")),
            model_concurrency=int(get("STEP_MODEL_CONCURRENCY", "8")),
            brokers=get("STEP_KAFKA_BROKERS", ""),
            topic=get("KAFKA_TOPIC", "codingdance.learning.v1"),
            group=get("STEP_KAFKA_GROUP", "step-curriculum-v1"),
            retention_days=int(get("STEP_RETENTION_DAYS", "30")),
        )
