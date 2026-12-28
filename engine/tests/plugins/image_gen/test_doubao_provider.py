"""Tests for the Doubao / Volcengine Seedream image_gen plugin."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

import plugins.image_gen.doubao as doubao_plugin


_PNG_HEX = (
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c6300010000000500010d0a2db40000000049454e44"
    "ae426082"
)


def _b64_png() -> str:
    import base64

    return base64.b64encode(bytes.fromhex(_PNG_HEX)).decode()


def _fake_response(*, b64=None, url=None):
    item = SimpleNamespace(b64_json=b64, url=url)
    return SimpleNamespace(data=[item])


@pytest.fixture(autouse=True)
def _tmp_hermes_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    yield tmp_path


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setenv("DOUBAO_API_KEY", "test-key")
    monkeypatch.setenv("DOUBAO_BASE_URL", "https://ark.example.com/api/v3")
    return doubao_plugin.DoubaoImageGenProvider()


def _patched_openai(fake_client: MagicMock):
    fake_openai = MagicMock()
    fake_openai.OpenAI.return_value = fake_client
    return patch.dict("sys.modules", {"openai": fake_openai})


class TestMetadata:
    def test_name(self, provider):
        assert provider.name == "doubao"

    def test_display_name(self, provider):
        assert provider.display_name == "豆包 Seedream"

    def test_default_model(self, provider):
        assert provider.default_model() == "doubao-seedream-4-0"

    def test_list_models(self, provider):
        models = provider.list_models()
        assert "doubao-seedream-4-0" in [m["id"] for m in models]

    def test_package_disabled_image_not_available(self, tmp_path, monkeypatch, provider):
        runtime = {
            "token": "jwt-token",
            "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
            "availableImageModels": [],
        }
        runtime_path = tmp_path / "vibe-org-runtime.json"
        runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
        assert provider.is_available() is False
        assert provider.list_models() == []

    def test_package_allows_listed_image_models(self, tmp_path, monkeypatch, provider):
        runtime = {
            "token": "jwt-token",
            "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
            "availableImageModels": [{"id": "doubao-seedream-4-5", "label": "4.5"}],
        }
        runtime_path = tmp_path / "vibe-org-runtime.json"
        runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
        assert provider.is_available() is True
        assert [m["id"] for m in provider.list_models()] == ["doubao-seedream-4-5"]


class TestCredentials:
    def test_platform_runtime_takes_priority(self, tmp_path, monkeypatch):
        runtime = {
            "token": "jwt-token",
            "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
            "imageModel": "ep-test-endpoint",
        }
        runtime_path = tmp_path / "vibe-org-runtime.json"
        runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
        monkeypatch.setenv("DOUBAO_API_KEY", "ignored")

        creds = doubao_plugin._resolve_credentials()
        assert creds["source"] == "platform"
        assert creds["api_key"] == "jwt-token"
        assert creds["base_url"] == "http://127.0.0.1:8080/api/proxy/v1"
        assert creds["model"] == "ep-test-endpoint"

    def test_direct_env_fallback(self, monkeypatch):
        monkeypatch.delenv("VIBE_ORG_RUNTIME_FILE", raising=False)
        monkeypatch.setenv("DOUBAO_API_KEY", "direct-key")
        monkeypatch.setenv("DOUBAO_IMAGE_ENDPOINT", "ep-direct")

        creds = doubao_plugin._resolve_credentials()
        assert creds["source"] == "direct"
        assert creds["api_key"] == "direct-key"
        assert creds["model"] == "ep-direct"


class TestAvailability:
    def test_unavailable_without_credentials(self, monkeypatch):
        monkeypatch.delenv("DOUBAO_API_KEY", raising=False)
        monkeypatch.delenv("VIBE_IMAGE_API_KEY", raising=False)
        assert doubao_plugin.DoubaoImageGenProvider().is_available() is False

    def test_available_with_env_key(self, monkeypatch):
        monkeypatch.setenv("DOUBAO_API_KEY", "test")
        assert doubao_plugin.DoubaoImageGenProvider().is_available() is True


class TestResolveSize:
    def test_square_default(self):
        assert doubao_plugin._resolve_size("square") == "2048x2048"

    def test_landscape(self):
        assert doubao_plugin._resolve_size("landscape") == "2848x1600"

    def test_classic_4_3(self):
        assert doubao_plugin._resolve_size("4:3") == "2304x1728"
        assert doubao_plugin._resolve_size("3:4") == "1728x2304"

    def test_legacy_size_map(self):
        assert doubao_plugin._resolve_size("square", "1024x1024") == "2048x2048"


class TestReferenceImages:
    def test_local_path_encodes_to_data_uri(self, tmp_path):
        png = bytes.fromhex(_PNG_HEX)
        image_path = tmp_path / "ref.png"
        image_path.write_bytes(png)

        encoded = doubao_plugin._to_seedream_image_ref(str(image_path))

        assert encoded.startswith("data:image/png;base64,")

    def test_at_image_ref_strips_prefix(self, tmp_path):
        png = bytes.fromhex(_PNG_HEX)
        image_path = tmp_path / "ref.png"
        image_path.write_bytes(png)

        encoded = doubao_plugin._to_seedream_image_ref(f"@image:{image_path}")

        assert encoded.startswith("data:image/png;base64,")

    def test_https_url_passthrough(self):
        url = "https://example.com/ref.png"
        assert doubao_plugin._to_seedream_image_ref(url) == url


class TestGenerate:
    def test_empty_prompt_rejected(self, provider):
        result = provider.generate("")
        assert result["success"] is False
        assert result["error_type"] == "invalid_argument"

    def test_missing_api_key(self, monkeypatch):
        monkeypatch.delenv("DOUBAO_API_KEY", raising=False)
        result = doubao_plugin.DoubaoImageGenProvider().generate("一只小猫")
        assert result["success"] is False
        assert result["error_type"] == "missing_api_key"

    def test_generate_via_openai_compat(self, provider, tmp_path):
        fake_client = MagicMock()
        fake_client.images.generate.return_value = _fake_response(
            url="https://example.com/cat.png"
        )

        with _patched_openai(fake_client):
            result = provider.generate("一只赛博朋克猫咪", aspect_ratio="square")

        assert result["success"] is True
        assert result["provider"] == "doubao"
        assert result["model"] == "doubao-seedream-4-0"
        assert result["aspect_ratio"] == "square"

        call_kwargs = fake_client.images.generate.call_args.kwargs
        assert call_kwargs["prompt"] == "一只赛博朋克猫咪"
        assert call_kwargs["size"] == "2048x2048"
        assert call_kwargs["extra_body"]["watermark"] is True

    def test_generate_with_reference_images(self, provider, tmp_path):
        png = bytes.fromhex(_PNG_HEX)
        primary = tmp_path / "primary.png"
        secondary = tmp_path / "style.png"
        primary.write_bytes(png)
        secondary.write_bytes(png)

        fake_client = MagicMock()
        fake_client.images.generate.return_value = _fake_response(
            url="https://example.com/out.png"
        )

        with _patched_openai(fake_client):
            result = provider.generate(
                "把图1换成图2的水彩风格",
                image_url=str(primary),
                reference_image_urls=[str(secondary)],
            )

        assert result["success"] is True
        assert result["modality"] == "image"

        extra = fake_client.images.generate.call_args.kwargs["extra_body"]
        assert extra["sequential_image_generation"] == "disabled"
        assert len(extra["image"]) == 2
        assert extra["image"][0].startswith("data:image/png;base64,")
        assert extra["image"][1].startswith("data:image/png;base64,")

    def test_generate_platform_proxy(self, tmp_path, monkeypatch):
        runtime = {
            "token": "jwt-token",
            "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
            "imageModel": "doubao-seedream-4-0",
        }
        runtime_path = tmp_path / "vibe-org-runtime.json"
        runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

        fake_client = MagicMock()
        fake_client.images.generate.return_value = _fake_response(b64=_b64_png())

        fake_openai = MagicMock()
        fake_openai.OpenAI.return_value = fake_client

        with patch.dict("sys.modules", {"openai": fake_openai}):
            result = doubao_plugin.DoubaoImageGenProvider().generate("一只小猫")
            assert result["success"] is True
            fake_openai.OpenAI.assert_called_once_with(
                api_key="jwt-token",
                base_url="http://127.0.0.1:8080/api/proxy/v1",
            )
