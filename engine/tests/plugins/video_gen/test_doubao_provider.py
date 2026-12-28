"""Tests for the Doubao Seedance video_gen provider."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from plugins.video_gen.doubao import (
    DoubaoVideoGenProvider,
    _build_content,
    _resolve_credentials,
)


def test_build_content_text_only():
    content, modality = _build_content("hello", image_url=None, last_frame_url=None, reference_image_urls=None)
    assert modality == "text"
    assert content == [{"type": "text", "text": "hello"}]


def test_build_content_first_last_frame():
    content, modality = _build_content(
        "transition",
        image_url="/tmp/first.png",
        last_frame_url="/tmp/last.png",
        reference_image_urls=None,
    )
    assert modality == "first_last"
    assert len(content) == 3
    assert content[1]["role"] == "first_frame"
    assert content[2]["role"] == "last_frame"


def test_build_content_reference_images(tmp_path: Path):
  img = tmp_path / "ref.png"
  img.write_bytes(b"fake")
  content, modality = _build_content(
      "style ref",
      image_url=None,
      last_frame_url=None,
      reference_image_urls=[str(img)],
  )
  assert modality == "reference"
  assert content[1]["role"] == "reference_image"


def test_resolve_credentials_from_org_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "videoProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/videos",
        "videoModel": "doubao-seedance",
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    creds = _resolve_credentials()
    assert creds["source"] == "platform"
    assert creds["api_key"] == "jwt-token"
    assert creds["base_url"] == "http://127.0.0.1:8080/api/proxy/v1/videos"


def test_package_disabled_video_not_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "videoProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/videos",
        "availableVideoModels": [],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    provider = DoubaoVideoGenProvider()
    assert provider.is_available() is False
    assert provider.list_models() == []


def test_package_allows_listed_video_models(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "videoProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/videos",
        "availableVideoModels": [{"id": "doubao-seedance-2.0", "label": "2.0"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    provider = DoubaoVideoGenProvider()
    assert provider.is_available() is True
    assert [m["id"] for m in provider.list_models()] == ["doubao-seedance-2.0"]


def test_generate_uses_platform_wait_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "videoProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/videos",
        "videoModel": "doubao-seedance",
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    calls: list[tuple[str, str, bool]] = []

    def fake_platform_request(creds, payload, *, wait):
        calls.append((creds["base_url"], payload["model"], wait))
        return {
            "id": "cgt-test",
            "status": "succeeded",
            "model": "doubao-seedance-1-5-pro",
            "content": {"video_url": "https://example.com/video.mp4"},
        }

    with patch("plugins.video_gen.doubao._platform_request", side_effect=fake_platform_request):
        with patch("plugins.video_gen.doubao._download_video", return_value=str(tmp_path / "out.mp4")):
            result = DoubaoVideoGenProvider().generate("一只猫在草地上奔跑")

    assert result["success"] is True
    assert calls == [("http://127.0.0.1:8080/api/proxy/v1/videos", "doubao-seedance", True)]
    assert result["modality"] == "text"
