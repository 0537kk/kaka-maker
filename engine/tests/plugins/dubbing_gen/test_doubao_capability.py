"""Package capability gates for Doubao dubbing_gen plugin."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from plugins.dubbing_gen.doubao import (
    DUBBING_GENERATE_SCHEMA,
    DUBBING_LIST_VOICES_SCHEMA,
    _check_dubbing_available,
    _handle_dubbing_list_voices,
    _resolve_backend_base_url,
    _strip_proxy_to_origin,
)


def test_missing_token_not_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
        "dubbingAvailable": True,
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)
    assert _check_dubbing_available() is False


def test_dubbing_disabled_not_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
        "dubbingAvailable": False,
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)
    assert _check_dubbing_available() is False


def test_package_allows_dubbing_when_token_and_flag(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
        "dubbingAvailable": True,
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)
    assert _check_dubbing_available() is True


def test_legacy_runtime_without_flag_still_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Missing dubbingAvailable must not gate off (only explicit False)."""
    runtime = {
        "token": "jwt-token",
        "backendUrl": "http://127.0.0.1:8080",
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)
    assert _check_dubbing_available() is True


def test_strip_proxy_base_to_origin():
    assert _strip_proxy_to_origin("http://127.0.0.1:8080/api/proxy/v1") == "http://127.0.0.1:8080"
    assert (
        _strip_proxy_to_origin("http://127.0.0.1:8080/api/proxy/v1/music")
        == "http://127.0.0.1:8080"
    )


def test_prefer_env_backend_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "proxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1",
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.setenv("VIBE_BACKEND_URL", "https://api.example.com")
    assert _resolve_backend_base_url() == "https://api.example.com"


def test_schemas_point_at_list_voices_tool():
    assert "dubbing_list_voices" in DUBBING_GENERATE_SCHEMA["description"]
    assert "models_dev_cache" in DUBBING_GENERATE_SCHEMA["description"]
    assert "音色" in DUBBING_LIST_VOICES_SCHEMA["description"]


def test_list_voices_uses_platform_payload(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "backendUrl": "http://127.0.0.1:8080",
        "dubbingAvailable": True,
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)

    platform = {
        "defaultVoice": "zh_female_peiqi_uranus_bigtts",
        "groups": [{"group": "动画角色", "voices": [{"id": "zh_female_peiqi_uranus_bigtts", "label": "佩奇猪 2.0"}]}],
        "voices": [{"id": "zh_female_peiqi_uranus_bigtts", "label": "佩奇猪 2.0"}],
        "instructionPresets": [{"label": "开心", "value": "用开心兴奋的语气说"}],
        "live": True,
    }
    with patch(
        "plugins.dubbing_gen.doubao._http_get_json",
        return_value=platform,
    ) as mock_get:
        raw = _handle_dubbing_list_voices({})
    payload = json.loads(raw)
    assert payload["success"] is True
    assert payload["source"] == "platform"
    assert payload["defaultVoice"] == "zh_female_peiqi_uranus_bigtts"
    assert payload["groups"][0]["group"] == "动画角色"
    assert payload["live"] is True
    mock_get.assert_called_once()
    assert mock_get.call_args[0][0] == "http://127.0.0.1:8080/api/tts/voices"


def test_list_voices_falls_back_when_fetch_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "backendUrl": "http://127.0.0.1:8080",
        "dubbingAvailable": True,
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    monkeypatch.delenv("VIBE_BACKEND_URL", raising=False)

    with patch(
        "plugins.dubbing_gen.doubao._http_get_json",
        side_effect=RuntimeError("boom"),
    ):
        raw = _handle_dubbing_list_voices({})
    payload = json.loads(raw)
    assert payload["success"] is True
    assert payload["source"] == "fallback"
    assert len(payload["groups"]) >= 1
    assert len(payload["instructionPresets"]) >= 1
    assert "boom" in payload["warning"]
