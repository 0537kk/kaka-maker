from __future__ import annotations

import datetime
import json
import logging
import os
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict
from agent.ssl_verify import urllib_ssl_context

logger = logging.getLogger(__name__)

_DEFAULT_BASE = "https://api.minimaxi.com"
_DEFAULT_MODEL = "music-2.6"

MUSIC_GENERATE_SCHEMA: Dict[str, Any] = {
    "name": "music_generate",
    "description": (
        "Generate original music with MiniMax. Use for text-to-music, with "
        "optional lyrics. Returns a local audio file path."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "prompt": {
                "type": "string",
                "description": "Required music brief: genre, mood, instrumentation, tempo, arrangement, etc.",
            },
            "title": {
                "type": "string",
                "description": "Optional song title hint. Especially useful when auto-generating lyrics first.",
            },
            "lyrics": {
                "type": "string",
                "description": "Optional lyrics to sing. Omit for instrumental-only requests.",
            },
            "is_instrumental": {
                "type": "boolean",
                "description": "Set true for instrumental / backing-track / no-vocals music.",
            },
            "lyrics_optimizer": {
                "type": "boolean",
                "description": "Let MiniMax lightly optimize the provided lyrics before composing.",
            },
            "model": {
                "type": "string",
                "description": "Optional MiniMax model id override (for example music-2.6 or music-2.6-free).",
            },
        },
        "required": ["prompt"],
    },
}


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".vibe-coding"))).expanduser()


def _audio_cache_dir() -> Path:
    path = _hermes_home() / "cache" / "audio"
    path.mkdir(parents=True, exist_ok=True)
    return path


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


def _org_available_models(key: str):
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
    proxy_base = str(org.get("musicProxyBaseUrl") or "").strip().rstrip("/")
    if not proxy_base:
        generic_proxy = str(org.get("proxyBaseUrl") or "").strip().rstrip("/")
        if generic_proxy:
            proxy_base = f"{generic_proxy}/music"
    if org.get("token") and proxy_base:
        return {
            "api_key": str(org["token"]),
            "base_url": proxy_base,
            "model": str(org.get("musicModel") or _DEFAULT_MODEL),
            "source": "platform",
        }

    api_key = (
        os.environ.get("VIBE_MUSIC_API_KEY")
        or os.environ.get("MINIMAX_API_KEY")
        or ""
    )
    base_url = os.environ.get("VIBE_MUSIC_BASE_URL") or _DEFAULT_BASE
    model = os.environ.get("VIBE_MUSIC_MODEL") or _DEFAULT_MODEL
    return {
        "api_key": str(api_key).strip(),
        "base_url": str(base_url).strip().rstrip("/"),
        "model": str(model).strip(),
        "source": "direct",
    }


def _check_music_gen_available() -> bool:
    catalog = _org_available_models("availableMusicModels")
    if catalog is not None and len(catalog) == 0:
        return False
    creds = _resolve_credentials()
    return bool(creds.get("api_key") and creds.get("base_url"))


def _http_json(url: str, *, api_key: str, body: Dict[str, Any], timeout: int = 750) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        },
        method="POST",
    )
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
                parsed.get("base_resp", {}).get("status_msg")
                or parsed.get("error", {}).get("message")
                or parsed.get("message")
                or detail
            )
        except json.JSONDecodeError:
            message = detail or str(exc)
        raise RuntimeError(message) from exc


def _music_generation_url(creds: Dict[str, str]) -> str:
    base_url = creds["base_url"].rstrip("/")
    return f"{base_url}/generations" if creds.get("source") == "platform" else f"{base_url}/v1/music_generation"


def _lyrics_generation_url(creds: Dict[str, str]) -> str:
    base_url = creds["base_url"].rstrip("/")
    return f"{base_url}/lyrics" if creds.get("source") == "platform" else f"{base_url}/v1/lyrics_generation"


def _base_status_code(payload: Dict[str, Any]) -> int:
    base_resp = payload.get("base_resp")
    if isinstance(base_resp, dict):
        return int(base_resp.get("status_code") or 0)
    return 0


def _base_status_message(payload: Dict[str, Any], fallback: str) -> str:
    base_resp = payload.get("base_resp")
    if isinstance(base_resp, dict):
        message = str(base_resp.get("status_msg") or "").strip()
        if message:
            return message
    return fallback


def _combine_music_prompt(prompt: str, style_tags: str) -> str:
    base = prompt.strip()
    style = style_tags.strip()
    if base and style:
        return f"{style}；{base}"
    return style or base


def _generate_lyrics(creds: Dict[str, str], prompt: str, title: str) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "mode": "write_full_song",
        "prompt": prompt,
    }
    if title:
        payload["title"] = title
    return _http_json(_lyrics_generation_url(creds), api_key=creds["api_key"], body=payload, timeout=180)


def _save_hex_audio(hex_data: str, extension: str) -> str:
    raw = bytes.fromhex(hex_data.strip().removeprefix("0x"))
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    short = uuid.uuid4().hex[:8]
    path = _audio_cache_dir() / f"minimax_music_{ts}_{short}.{extension}"
    path.write_bytes(raw)
    return str(path)


def _success_response(
    *,
    audio: str,
    model: str,
    prompt: str,
    lyrics: str,
    is_instrumental: bool,
    provider: str,
    extra: Dict[str, Any] | None = None,
) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "success": True,
        "audio": audio,
        "host_audio": audio,
        "model": model,
        "prompt": prompt,
        "lyrics": lyrics,
        "is_instrumental": bool(is_instrumental),
        "provider": provider,
    }
    if extra:
        for key, value in extra.items():
            payload.setdefault(key, value)
    return payload


def _error_response(
    *,
    error: str,
    error_type: str = "provider_error",
    provider: str = "minimax",
    model: str = "",
    prompt: str = "",
) -> Dict[str, Any]:
    return {
        "success": False,
        "audio": None,
        "error": error,
        "error_type": error_type,
        "provider": provider,
        "model": model,
        "prompt": prompt,
    }


def _handle_music_generate(args: Dict[str, Any], **_kwargs: Any) -> Dict[str, Any]:
    prompt = str(args.get("prompt") or "").strip()
    title = str(args.get("title") or "").strip()
    lyrics = str(args.get("lyrics") or "").strip()
    is_instrumental = bool(args.get("is_instrumental"))
    lyrics_optimizer = bool(args.get("lyrics_optimizer"))

    if not prompt:
        return _error_response(error="Prompt is required", error_type="invalid_argument")

    creds = _resolve_credentials()
    if not creds.get("api_key") or not creds.get("base_url"):
        return _error_response(
            error="MiniMax 音乐生成未配置。机构用户请登录；开发者请设置 VIBE_MUSIC_API_KEY 或 MINIMAX_API_KEY。",
            error_type="missing_api_key",
        )

    model = str(args.get("model") or creds.get("model") or _DEFAULT_MODEL).strip() or _DEFAULT_MODEL
    style_tags = ""
    song_title = title
    lyrics_source = "none" if is_instrumental else ("user" if lyrics else "generated")
    composed_prompt = prompt

    if not is_instrumental and not lyrics:
        try:
            lyrics_result = _generate_lyrics(creds, prompt, title)
        except Exception as exc:  # noqa: BLE001
            logger.error("minimax lyrics gen failed: %s", exc, exc_info=True)
            return _error_response(
                error=f"MiniMax 歌词生成失败: {exc}",
                error_type="lyrics_api_error",
                model=model,
                prompt=prompt,
            )

        if _base_status_code(lyrics_result) != 0:
            return _error_response(
                error=_base_status_message(lyrics_result, "MiniMax 歌词生成失败"),
                error_type="lyrics_api_error",
                model=model,
                prompt=prompt,
            )

        lyrics = str(lyrics_result.get("lyrics") or "").strip()
        if not lyrics:
            return _error_response(
                error="MiniMax 已返回成功，但没有生成歌词",
                error_type="empty_lyrics",
                model=model,
                prompt=prompt,
            )

        style_tags = str(lyrics_result.get("style_tags") or "").strip()
        song_title = str(lyrics_result.get("song_title") or title or "").strip()
        composed_prompt = _combine_music_prompt(prompt, style_tags)

    payload: Dict[str, Any] = {
        "model": model,
        "prompt": composed_prompt,
        "stream": False,
        "output_format": "hex",
        "is_instrumental": is_instrumental,
        "lyrics_optimizer": False if not is_instrumental else lyrics_optimizer,
        "audio_setting": {
            "sample_rate": 44100,
            "bitrate": 256000,
            "format": "mp3",
        },
    }
    if lyrics and not is_instrumental:
        payload["lyrics"] = lyrics

    try:
        response = _http_json(_music_generation_url(creds), api_key=creds["api_key"], body=payload)
    except Exception as exc:  # noqa: BLE001
        logger.error("minimax music gen failed: %s", exc, exc_info=True)
        return _error_response(
            error=f"MiniMax 音乐生成失败: {exc}",
            error_type="api_error",
            model=model,
            prompt=prompt,
        )

    base_resp = response.get("base_resp") if isinstance(response.get("base_resp"), dict) else {}
    status_code = int(base_resp.get("status_code") or 0)
    if status_code != 0:
        return _error_response(
            error=str(base_resp.get("status_msg") or "MiniMax returned an error"),
            error_type="api_error",
            model=model,
            prompt=prompt,
        )

    data = response.get("data") if isinstance(response.get("data"), dict) else {}
    music_status = int(data.get("status") or 0)
    if music_status != 2:
        return _error_response(
            error="MiniMax 音乐仍在处理中，当前实现需要接口返回最终音频后才能继续。",
            error_type="generation_pending",
            model=model,
            prompt=prompt,
        )

    audio_hex = str(data.get("audio") or "").strip()
    if not audio_hex:
        return _error_response(
            error="MiniMax 响应中没有音频数据",
            error_type="empty_response",
            model=model,
            prompt=prompt,
        )

    extra_info = response.get("extra_info") if isinstance(response.get("extra_info"), dict) else {}
    extension = str(extra_info.get("format") or payload["audio_setting"]["format"] or "mp3").strip().lower() or "mp3"
    try:
        saved = _save_hex_audio(audio_hex, extension)
    except Exception as exc:  # noqa: BLE001
        logger.error("could not cache minimax audio: %s", exc, exc_info=True)
        return _error_response(
            error=f"MiniMax 音频缓存失败: {exc}",
            error_type="io_error",
            model=model,
            prompt=prompt,
        )

    return _success_response(
        audio=saved,
        model=model,
        prompt=prompt,
        lyrics=lyrics,
        is_instrumental=is_instrumental,
        provider="minimax",
        extra={
            "source": creds.get("source", ""),
            "trace_id": response.get("trace_id"),
            "song_title": song_title,
            "style_tags": style_tags,
            "lyrics_source": lyrics_source,
            "composed_prompt": composed_prompt,
        },
    )


def register(ctx: Any) -> None:
    ctx.register_tool(
        name="music_generate",
        toolset="music_gen",
        schema=MUSIC_GENERATE_SCHEMA,
        handler=_handle_music_generate,
        check_fn=_check_music_gen_available,
        emoji="🎵",
    )
