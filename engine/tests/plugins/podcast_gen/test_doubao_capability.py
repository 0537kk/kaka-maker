"""Package capability gates for Doubao podcast_gen plugin."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from plugins.podcast_gen.doubao import (
    _check_podcast_gen_available,
    _handle_podcast_draft,
    _handle_podcast_generate,
    _normalize_script,
)


def test_package_disabled_podcast_not_available(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "podcastProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/podcast",
        "availablePodcastModels": [],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    assert _check_podcast_gen_available() is False


def test_package_allows_podcast_when_catalog_present(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "podcastProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/podcast",
        "availablePodcastModels": [{"id": "doubao-podcast-tts", "label": "豆包播客"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))
    assert _check_podcast_gen_available() is True


def test_normalize_script_maps_aliases():
    lines = _normalize_script(
        [
            {"speaker": "host", "text": "你好"},
            {"speaker": "2", "text": "你好呀"},
            {"speaker": "a", "text": "今天聊聊 AI"},
            {"speaker": "b", "text": ""},
        ]
    )
    assert lines == [
        {"speaker": "a", "text": "你好"},
        {"speaker": "b", "text": "你好呀"},
        {"speaker": "a", "text": "今天聊聊 AI"},
    ]


def test_handle_podcast_draft_returns_script_without_http():
    result = _handle_podcast_draft(
        {
            "title": "熊猫",
            "script": [
                {"speaker": "a", "text": "开场"},
                {"speaker": "b", "text": "回应"},
            ],
        }
    )
    assert result["success"] is True
    assert result["status"] == "draft"
    assert result["title"] == "熊猫"
    assert len(result["script"]) == 2
    assert "audio_url" not in result


def test_handle_podcast_draft_rejects_empty_script():
    result = _handle_podcast_draft({"title": "空", "script": []})
    assert result["success"] is False
    assert result["status"] == "draft"


def test_handle_polls_until_succeeded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "podcastProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/podcast",
        "podcastModel": "doubao-podcast-tts",
        "availablePodcastModels": [{"id": "doubao-podcast-tts", "label": "豆包播客"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    calls = {"n": 0}

    def fake_http(method, url, *, api_key, body=None, timeout=60):
        calls["n"] += 1
        if method == "POST":
            assert url.endswith("/generations")
            assert body["script"][0]["speaker"] == "a"
            return {"id": "pod_1", "status": "queued"}
        assert method == "GET"
        assert url.endswith("/generations/pod_1")
        if calls["n"] < 3:
            return {"id": "pod_1", "status": "running"}
        return {
            "id": "pod_1",
            "status": "succeeded",
            "action": 3,
            "title": "夏日对话",
            "model": "doubao-podcast-tts",
            "script": [
                {"speaker": "a", "text": "hi"},
                {"speaker": "b", "text": "hey"},
            ],
            "output": {
                "audio_url": "https://cdn.example/podcast.mp3",
                "duration_seconds": 12.5,
                "round_count": 2,
            },
            "usage": {
                "input_text_tokens": 40,
                "output_audio_tokens": 300,
                "charged_credits": 8,
            },
        }

    with patch("plugins.podcast_gen.doubao._http_json", side_effect=fake_http), patch(
        "plugins.podcast_gen.doubao.time.sleep", return_value=None
    ):
        result = _handle_podcast_generate(
            {
                "title": "夏日对话",
                "script": [
                    {"speaker": "a", "text": "hi"},
                    {"speaker": "b", "text": "hey"},
                ],
            }
        )

    assert result["success"] is True
    assert result["audio_url"] == "https://cdn.example/podcast.mp3"
    assert result["charged_credits"] == 8
    assert result["task_id"] == "pod_1"


def test_handle_action4_prompt_rejected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "podcastProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/podcast",
        "availablePodcastModels": [{"id": "doubao-podcast-tts", "label": "豆包播客"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    with patch("plugins.podcast_gen.doubao._http_json") as http_mock:
        result = _handle_podcast_generate({"title": "蓝色天空", "prompt": "为什么天空是蓝色的？"})

    assert result["success"] is False
    assert result["error_type"] == "invalid_argument"
    http_mock.assert_not_called()


def test_handle_resumes_existing_task_id(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    runtime = {
        "token": "jwt-token",
        "podcastProxyBaseUrl": "http://127.0.0.1:8080/api/proxy/v1/podcast",
        "availablePodcastModels": [{"id": "doubao-podcast-tts", "label": "豆包播客"}],
    }
    runtime_path = tmp_path / "vibe-org-runtime.json"
    runtime_path.write_text(json.dumps(runtime), encoding="utf-8")
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(runtime_path))

    def fake_http(method, url, *, api_key, body=None, timeout=60):
        assert method == "GET"
        assert url.endswith("/generations/pod_resume")
        return {
            "id": "pod_resume",
            "status": "succeeded",
            "action": 3,
            "script": [{"speaker": "a", "text": "续"}],
            "output": {"audio_url": "https://cdn.example/resume.mp3", "duration_seconds": 3, "round_count": 1},
            "usage": {"input_text_tokens": 0, "output_audio_tokens": 75, "charged_credits": 1},
        }

    with patch("plugins.podcast_gen.doubao._http_json", side_effect=fake_http), patch(
        "plugins.podcast_gen.doubao.time.sleep", return_value=None
    ):
        result = _handle_podcast_generate({"task_id": "pod_resume"})

    assert result["success"] is True
    assert result["task_id"] == "pod_resume"
    assert result["audio_url"] == "https://cdn.example/resume.mp3"
