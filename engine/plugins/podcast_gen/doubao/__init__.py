"""
Doubao podcast TTS via the Vibe Java platform proxy.

    POST {podcastProxyBaseUrl}/generations
    GET  {podcastProxyBaseUrl}/generations/{task_id}
    POST {podcastProxyBaseUrl}/generations/{task_id}/cover

Product path: structured dialogue ``script`` only (upstream action=3).
One-shot prompt / action=4 is not supported.

Resume:
  - Pass ``task_id`` to continue polling an existing generation without recreating.
"""

from __future__ import annotations

import json
import logging
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional
from agent.ssl_verify import urllib_ssl_context

logger = logging.getLogger(__name__)

_DEFAULT_MODEL = "doubao-podcast-tts"
_POLL_INTERVAL_SEC = 2
_MAX_WAIT_SEC = 900

_SCRIPT_ITEMS = {
    "type": "object",
    "properties": {
        "speaker": {"type": "string"},
        "text": {"type": "string"},
    },
    "required": ["speaker", "text"],
}

PODCAST_DRAFT_SCHEMA: Dict[str, Any] = {
    "name": "podcast_draft",
    "description": (
        "Present a two-speaker podcast dialogue draft for the user to review "
        "and edit. Call this BEFORE audio synthesis. Pass script with speaker "
        'a/b turns. Do NOT synthesize audio here — wait until the user confirms, '
        "then call podcast_generate once with the confirmed script."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {
                "type": "string",
                "description": "Optional podcast episode title.",
            },
            "script": {
                "type": "array",
                "description": (
                    "Required dialogue turns. Each item needs speaker "
                    '("a" / "b") and text.'
                ),
                "items": _SCRIPT_ITEMS,
            },
        },
        "required": ["script"],
    },
}

PODCAST_GENERATE_SCHEMA: Dict[str, Any] = {
    "name": "podcast_generate",
    "description": (
        "Synthesize podcast audio from a confirmed structured dialogue script. "
        "Only call AFTER the user confirmed the draft (UI button or explicit "
        "confirm). Pass the exact confirmed script (speaker a/b + text). "
        "Do not call with only a topic/prompt. Do not call before podcast_draft "
        "unless the user already confirmed. Optional task_id resumes polling; "
        "generate_cover adds a cover image."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "title": {
                "type": "string",
                "description": "Optional podcast episode title.",
            },
            "speaker_a": {
                "type": "string",
                "description": "Optional speaker A voice id override.",
            },
            "speaker_b": {
                "type": "string",
                "description": "Optional speaker B voice id override.",
            },
            "script": {
                "type": "array",
                "description": (
                    "Required confirmed dialogue turns. Each item needs speaker "
                    '("a" / "b" or a full voice id) and text.'
                ),
                "items": _SCRIPT_ITEMS,
            },
            "task_id": {
                "type": "string",
                "description": (
                    "Resume polling an existing podcast generation task "
                    "(do not recreate). Use after a previous timeout."
                ),
            },
            "generate_cover": {
                "type": "boolean",
                "description": "If true, also generate a square podcast cover image (billed as image).",
            },
        },
    },
}


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".vibe-coding"))).expanduser()


def _load_org_runtime() -> Dict[str, Any]:
    runtime_path = os.environ.get("VIBE_ORG_RUNTIME_FILE", "").strip()
    if not runtime_path:
        runtime_path = str(_hermes_home() / "vibe-org-runtime.json")
    path = Path(runtime_path).expanduser()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as exc:  # noqa: BLE001
        logger.debug("could not read org runtime %s: %s", path, exc)
        return {}


def _org_available_models(key: str) -> Optional[List[Any]]:
    """Return the org runtime catalog for ``key`` when this is a platform session.

    - ``None``: not a platform session, or key missing (direct / legacy — do not gate).
    - ``[]``: package disabled this modality.
    - non-empty list: allowed models from runtime-config.
    """
    org = _load_org_runtime()
    if not org.get("token"):
        return None
    models = org.get(key)
    if not isinstance(models, list):
        return None
    return models


def _resolve_credentials() -> Dict[str, str]:
    org = _load_org_runtime()
    proxy_base = str(org.get("podcastProxyBaseUrl") or "").strip().rstrip("/")
    if not proxy_base:
        generic_proxy = str(org.get("proxyBaseUrl") or "").strip().rstrip("/")
        if generic_proxy:
            proxy_base = f"{generic_proxy}/podcast"
    if org.get("token") and proxy_base:
        return {
            "api_key": str(org["token"]),
            "base_url": proxy_base,
            "model": str(org.get("podcastModel") or _DEFAULT_MODEL),
            "source": "platform",
        }

    api_key = (
        os.environ.get("VIBE_PODCAST_API_KEY")
        or os.environ.get("DOUBAO_API_KEY")
        or ""
    )
    base_url = os.environ.get("VIBE_PODCAST_BASE_URL") or ""
    model = os.environ.get("VIBE_PODCAST_MODEL") or _DEFAULT_MODEL
    return {
        "api_key": str(api_key).strip(),
        "base_url": str(base_url).strip().rstrip("/"),
        "model": str(model).strip(),
        "source": "direct",
    }


def _check_podcast_gen_available() -> bool:
    catalog = _org_available_models("availablePodcastModels")
    if catalog is not None and len(catalog) == 0:
        return False
    creds = _resolve_credentials()
    return bool(creds.get("api_key") and creds.get("base_url"))


def _http_json(
    method: str,
    url: str,
    *,
    api_key: str,
    body: Optional[Dict[str, Any]] = None,
    timeout: int = 60,
) -> Dict[str, Any]:
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=urllib_ssl_context()) as resp:
            raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw else {}
            return parsed if isinstance(parsed, dict) else {"data": parsed}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(detail)
            message = (
                (parsed.get("error") or {}).get("message")
                if isinstance(parsed.get("error"), dict)
                else None
            ) or parsed.get("message") or detail
        except json.JSONDecodeError:
            message = detail or str(exc)
        raise RuntimeError(message) from exc


def _normalize_script(raw: Any) -> List[Dict[str, str]]:
    if not isinstance(raw, list):
        return []
    lines: List[Dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        speaker = str(item.get("speaker") or "").strip()
        text = str(item.get("text") or "").strip()
        if not text:
            continue
        role = speaker.lower()
        if role in {"1", "host", "host_a", "speaker_a"}:
            speaker = "a"
        elif role in {"2", "guest", "host_b", "speaker_b"}:
            speaker = "b"
        elif role not in {"a", "b"} and speaker:
            # Keep full voice ids as-is; empty speaker defaults to a.
            pass
        elif not speaker:
            speaker = "a"
        lines.append({"speaker": speaker, "text": text})
    return lines


def _error_response(
    *,
    error: str,
    error_type: str = "provider_error",
    provider: str = "doubao",
    model: str = "",
    title: str = "",
    script: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    return {
        "success": False,
        "audio_url": None,
        "audio": None,
        "error": error,
        "error_type": error_type,
        "provider": provider,
        "model": model,
        "title": title,
        "script": script or [],
    }


def _success_response(
    *,
    audio_url: str,
    model: str,
    title: str,
    script: List[Dict[str, str]],
    duration_seconds: float,
    round_count: int,
    usage: Dict[str, Any],
    task_id: str,
    cover_url: str = "",
    action: int = 3,
    provider: str = "doubao",
) -> Dict[str, Any]:
    charged = usage.get("charged_credits")
    result: Dict[str, Any] = {
        "success": True,
        "audio_url": audio_url,
        "audio": audio_url,
        "host_audio": audio_url,
        "model": model,
        "title": title,
        "script": script,
        "duration_seconds": duration_seconds,
        "round_count": round_count,
        "usage": usage,
        "charged_credits": charged,
        "task_id": task_id,
        "action": action,
        "provider": provider,
    }
    if cover_url:
        result["cover_url"] = cover_url
        result["cover"] = cover_url
    return result


def _format_progress_preview(task: Dict[str, Any]) -> str:
    progress = task.get("progress") if isinstance(task.get("progress"), dict) else {}
    completed = int(progress.get("completed_rounds") or 0)
    total = int(progress.get("total_rounds") or 0)
    percent = int(progress.get("percent") or 0)
    phase = str(progress.get("phase") or "").strip().lower()
    status = str(task.get("status") or "").strip().lower()

    if status == "succeeded" or phase == "done":
        return "合成完成"
    if phase == "covering":
        return f"生成封面中… · {percent}%" if percent > 0 else "生成封面中…"
    if phase == "uploading":
        return f"上传音频中… · {percent}%" if percent > 0 else "上传音频中…"
    if phase == "finalizing":
        return f"封装音频中… · {completed}/{total}" if total > 0 else "封装音频中…"

    parts: List[str] = []
    if total > 0:
        parts.append(f"{completed}/{total}")
    if percent > 0:
        parts.append(f"{percent}%")
    if not parts:
        return "合成中 0%"
    return "合成中 " + " · ".join(parts)


def _poll_task(creds: Dict[str, str], task_id: str) -> Dict[str, Any]:
    from agent.tool_progress_context import emit_tool_progress

    base = creds["base_url"].rstrip("/")
    deadline = time.time() + _MAX_WAIT_SEC
    last_preview = ""
    emit_tool_progress("podcast_generate", "合成中 0%", phase="queued", percent=0)
    while time.time() < deadline:
        task = _http_json(
            "GET",
            f"{base}/generations/{task_id}",
            api_key=creds["api_key"],
            timeout=60,
        )
        status = str(task.get("status") or "").strip().lower()
        progress = task.get("progress") if isinstance(task.get("progress"), dict) else {}
        preview = _format_progress_preview(task)
        if preview != last_preview:
            last_preview = preview
            logger.info("podcast progress %s: %s", task_id, preview)
            emit_tool_progress(
                "podcast_generate",
                preview,
                completed_rounds=int(progress.get("completed_rounds") or 0),
                total_rounds=int(progress.get("total_rounds") or 0),
                percent=int(progress.get("percent") or 0),
                phase=str(progress.get("phase") or ""),
                duration_seconds=progress.get("duration_seconds"),
            )
        if status in {"succeeded", "failed"}:
            return task
        time.sleep(_POLL_INTERVAL_SEC)
    raise RuntimeError(
        f"播客生成超时（约 {_MAX_WAIT_SEC // 60} 分钟）。可用 task_id={task_id} 继续轮询。"
    )


def _create_and_poll(creds: Dict[str, str], payload: Dict[str, Any]) -> Dict[str, Any]:
    base = creds["base_url"].rstrip("/")
    created = _http_json(
        "POST",
        f"{base}/generations",
        api_key=creds["api_key"],
        body=payload,
        timeout=60,
    )
    task_id = str(created.get("id") or "").strip()
    status = str(created.get("status") or "").strip().lower()
    if status in {"succeeded", "failed"}:
        return created
    if not task_id:
        raise RuntimeError("播客任务创建成功但未返回任务 id")
    return _poll_task(creds, task_id)


def _maybe_generate_cover(creds: Dict[str, str], task_id: str, response: Dict[str, Any]) -> Dict[str, Any]:
    output = response.get("output") if isinstance(response.get("output"), dict) else {}
    if str(output.get("cover_url") or "").strip():
        return response
    base = creds["base_url"].rstrip("/")
    try:
        return _http_json(
            "POST",
            f"{base}/generations/{task_id}/cover",
            api_key=creds["api_key"],
            body={},
            timeout=120,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("podcast cover generation failed for %s: %s", task_id, exc)
        return response


def _handle_podcast_draft(args: Dict[str, Any], **_kwargs: Any) -> Dict[str, Any]:
    title = str(args.get("title") or "").strip()
    script = _normalize_script(args.get("script"))
    if not script:
        return {
            "success": False,
            "status": "draft",
            "error": "播客对话稿不能为空，请提供 script（speaker a/b + text）",
            "error_type": "invalid_argument",
            "title": title,
            "script": [],
        }
    return {
        "success": True,
        "status": "draft",
        "title": title,
        "script": script,
        "round_count": len(script),
        "provider": "doubao",
    }


def _handle_podcast_generate(args: Dict[str, Any], **_kwargs: Any) -> Dict[str, Any]:
    title = str(args.get("title") or "").strip()
    speaker_a = str(args.get("speaker_a") or "").strip()
    speaker_b = str(args.get("speaker_b") or "").strip()
    prompt = str(args.get("prompt") or args.get("prompt_text") or "").strip()
    script = _normalize_script(args.get("script"))
    task_id = str(args.get("task_id") or "").strip()
    generate_cover = bool(args.get("generate_cover"))

    raw_action = args.get("action")
    mode = str(args.get("mode") or "").strip().lower()
    asks_action4 = False
    if raw_action is not None:
        try:
            asks_action4 = int(raw_action) == 4
        except (TypeError, ValueError):
            asks_action4 = str(raw_action).strip() == "4"
    if mode in {"4", "prompt", "creative", "oneshot"}:
        asks_action4 = True

    if not task_id:
        if asks_action4 or (prompt and not script):
            return _error_response(
                error=(
                    "已不支持一句话/创意模式播客；请先用 podcast_draft 提交对话稿，"
                    "等用户确认后再调用 podcast_generate(script=[...])。"
                ),
                error_type="invalid_argument",
                title=title,
            )
        if not script:
            return _error_response(
                error="播客对话稿不能为空，请提供 script（speaker a/b + text）",
                error_type="invalid_argument",
                title=title,
            )

    creds = _resolve_credentials()
    if not creds.get("api_key") or not creds.get("base_url"):
        return _error_response(
            error="豆包播客生成未配置。机构用户请登录；开发者请设置 VIBE_PODCAST_BASE_URL 与 API Key。",
            error_type="missing_api_key",
            title=title,
            script=script,
        )

    model = str(creds.get("model") or _DEFAULT_MODEL).strip() or _DEFAULT_MODEL

    try:
        if task_id:
            response = _poll_task(creds, task_id)
        else:
            payload: Dict[str, Any] = {"action": 3, "script": script}
            if title:
                payload["title"] = title
            if speaker_a:
                payload["speaker_a"] = speaker_a
            if speaker_b:
                payload["speaker_b"] = speaker_b
            if generate_cover:
                payload["generate_cover"] = True
            response = _create_and_poll(creds, payload)
            task_id = str(response.get("id") or task_id).strip()
            if generate_cover and task_id:
                response = _maybe_generate_cover(creds, task_id, response)
    except Exception as exc:  # noqa: BLE001
        logger.error("doubao podcast gen failed: %s", exc, exc_info=True)
        return _error_response(
            error=f"豆包播客生成失败: {exc}",
            error_type="api_error",
            model=model,
            title=title,
            script=script,
        )

    status = str(response.get("status") or "").strip().lower()
    if status == "failed":
        err = response.get("error") if isinstance(response.get("error"), dict) else {}
        message = str(err.get("message") or response.get("message") or "播客生成失败")
        return _error_response(
            error=message,
            error_type="api_error",
            model=model,
            title=title,
            script=script,
        )

    if status != "succeeded":
        pending_id = str(response.get("id") or task_id or "").strip()
        return _error_response(
            error=(
                f"播客任务未完成（status={status or 'unknown'}）"
                + (f"。可用 task_id={pending_id} 继续轮询。" if pending_id else "")
            ),
            error_type="generation_pending",
            model=model,
            title=title,
            script=script,
        )

    output = response.get("output") if isinstance(response.get("output"), dict) else {}
    audio_url = str(output.get("audio_url") or "").strip()
    if not audio_url:
        return _error_response(
            error="播客已成功但未返回 audio_url",
            error_type="empty_response",
            model=model,
            title=title,
            script=script,
        )

    usage = response.get("usage") if isinstance(response.get("usage"), dict) else {}
    result_title = str(response.get("title") or title or "").strip()
    result_script = _normalize_script(response.get("script")) or script
    cover_url = str(output.get("cover_url") or "").strip()

    return _success_response(
        audio_url=audio_url,
        model=str(response.get("model") or model),
        title=result_title,
        script=result_script,
        duration_seconds=float(output.get("duration_seconds") or 0),
        round_count=int(output.get("round_count") or len(result_script)),
        usage={
            "input_text_tokens": int(usage.get("input_text_tokens") or 0),
            "output_audio_tokens": int(usage.get("output_audio_tokens") or 0),
            "charged_credits": int(usage.get("charged_credits") or 0),
        },
        task_id=str(response.get("id") or task_id or ""),
        cover_url=cover_url,
        action=3,
    )


def register(ctx: Any) -> None:
    ctx.register_tool(
        name="podcast_draft",
        toolset="podcast_gen",
        schema=PODCAST_DRAFT_SCHEMA,
        handler=_handle_podcast_draft,
        check_fn=_check_podcast_gen_available,
        emoji="📝",
    )
    ctx.register_tool(
        name="podcast_generate",
        toolset="podcast_gen",
        schema=PODCAST_GENERATE_SCHEMA,
        handler=_handle_podcast_generate,
        check_fn=_check_podcast_gen_available,
        emoji="🎙️",
    )
