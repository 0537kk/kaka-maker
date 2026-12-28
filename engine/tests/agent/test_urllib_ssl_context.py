"""urllib media plugins must verify TLS with certifi, not only the OS store."""

import ssl

import certifi
import pytest

from agent import ssl_verify


@pytest.fixture(autouse=True)
def _reset_cache(monkeypatch):
    monkeypatch.setattr(ssl_verify, "_URLLIB_CONTEXT", None)
    for var in ("HERMES_CA_BUNDLE", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"):
        monkeypatch.delenv(var, raising=False)


def test_context_verifies_and_loads_certifi_roots():
    ctx = ssl_verify.urllib_ssl_context()
    assert ctx.verify_mode == ssl.CERT_REQUIRED
    assert ctx.check_hostname is True
    certifi_roots = ssl.create_default_context(cafile=certifi.where()).get_ca_certs()
    assert len(ctx.get_ca_certs()) >= len(certifi_roots) > 0


def test_context_is_cached():
    assert ssl_verify.urllib_ssl_context() is ssl_verify.urllib_ssl_context()


def test_explicit_ca_bundle_env_is_honored(monkeypatch, tmp_path):
    bundle = tmp_path / "ca.pem"
    bundle.write_bytes(open(certifi.where(), "rb").read())
    monkeypatch.setenv("HERMES_CA_BUNDLE", str(bundle))
    assert ssl_verify.urllib_ssl_context().verify_mode == ssl.CERT_REQUIRED


def test_missing_ca_env_falls_back_to_certifi(monkeypatch):
    monkeypatch.setenv("HERMES_CA_BUNDLE", "/nonexistent/ca.pem")
    assert len(ssl_verify.urllib_ssl_context().get_ca_certs()) > 0
