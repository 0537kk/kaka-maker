"""Package capability gates for MiniMax music_gen plugin."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from plugins.music_gen.minimax import _check_music_gen_available


def test_package_disabled_music_not_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "musicProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/music",
        "availableMusicModels": [],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    assert _check_music_gen_available() is False


def test_package_allows_music_when_catalog_present(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "musicProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/music",
        "availableMusicModels": [{"id": "music-2.6", "label": "Music 2.6"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    assert _check_music_gen_available() is True
