"""TLS verify resolution for httpx/OpenAI provider clients."""

from __future__ import annotations

import logging
import os
import ssl
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger(__name__)


def _coerce_insecure(ssl_verify: Any) -> bool:
    if ssl_verify is False:
        return True
    if isinstance(ssl_verify, str) and ssl_verify.strip().lower() in {"false", "0", "no", "off"}:
        return True
    return False


_URLLIB_CONTEXT: Optional[ssl.SSLContext] = None


def urllib_ssl_context() -> ssl.SSLContext:
    """TLS context for ``urllib.request.urlopen`` calls to HTTPS endpoints.

    Plain ``urlopen`` uses the OS root store on Windows. Machines with an
    outdated store cannot build the chain for current Let's Encrypt
    certificates (ISRG Root X1) and fail with ``SSL certificate verify failed``,
    while httpx/OpenAI clients (certifi) keep working. Prefer certifi's bundle
    (or an explicit CA env var) and additionally load the system store so
    corporate / school proxy roots still verify.
    """
    global _URLLIB_CONTEXT
    if _URLLIB_CONTEXT is not None:
        return _URLLIB_CONTEXT

    cafile = ""
    for env_var in ("HERMES_CA_BUNDLE", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"):
        candidate = os.getenv(env_var, "").strip()
        if candidate and os.path.isfile(str(Path(candidate).expanduser())):
            cafile = str(Path(candidate).expanduser())
            break
    if not cafile:
        try:
            import certifi

            cafile = str(certifi.where())
        except Exception as exc:  # noqa: BLE001
            logger.warning("certifi unavailable, using system CA store only: %s", exc)

    try:
        ctx = ssl.create_default_context(cafile=cafile) if cafile else ssl.create_default_context()
        if cafile:
            try:
                ctx.load_default_certs()
            except Exception as exc:  # noqa: BLE001
                logger.debug("could not add system CA store: %s", exc)
    except Exception as exc:  # noqa: BLE001
        logger.warning("could not build certifi SSL context (%s); using default", exc)
        ctx = ssl.create_default_context()

    _URLLIB_CONTEXT = ctx
    return ctx


def resolve_httpx_verify(
    *,
    ca_bundle: Optional[str] = None,
    ssl_verify: Any = None,
    base_url: str = "",
) -> bool | ssl.SSLContext:
    """Resolve httpx ``verify`` for provider HTTP clients.

    Priority:
    1. ``ssl_verify: false`` — disable verification (local dev only)
    2. explicit ``ca_bundle`` (per-provider ``ssl_ca_cert`` config field)
    3. ``HERMES_CA_BUNDLE``, ``SSL_CERT_FILE``, ``REQUESTS_CA_BUNDLE``,
       ``CURL_CA_BUNDLE`` env vars
    4. ``True`` (httpx/certifi default)

    ``base_url`` is used only for the insecure-mode warning message.
    """
    if _coerce_insecure(ssl_verify):
        logger.warning(
            "TLS certificate verification DISABLED (ssl_verify: false) for %s — "
            "this is intended for local development only and is unsafe on any "
            "network you do not fully control.",
            base_url or "a custom provider endpoint",
        )
        return False

    effective_ca = (
        (ca_bundle or "").strip()
        or os.getenv("HERMES_CA_BUNDLE", "").strip()
        or os.getenv("SSL_CERT_FILE", "").strip()
        or os.getenv("REQUESTS_CA_BUNDLE", "").strip()
        or os.getenv("CURL_CA_BUNDLE", "").strip()
    )
    if effective_ca:
        ca_path = str(Path(effective_ca).expanduser())
        if os.path.isfile(ca_path):
            return ssl.create_default_context(cafile=ca_path)
        logger.warning(
            "CA bundle path does not exist: %s — falling back to default certificates",
            effective_ca,
        )
    return True
