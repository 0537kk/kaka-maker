"""
Doubao dubbing / narration via the Vibe Java platform TTS endpoint.

    POST {backendBaseUrl}/api/tts/speak
    Authorization: Bearer {token}
    JSON: { text, voice?, speed?, instruction?, purpose: "dubbing" }

Credentials come from vibe-org-runtime.json (org sessions only).
"""

from __future__ import annotations

import base64
import datetime
import json
import logging
import os
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from agent.ssl_verify import urllib_ssl_context

logger = logging.getLogger(__name__)

_PROXY_SUFFIX = "/api/proxy/v1"
_DATA_URL_RE = re.compile(r"^data:([^;,]+)?(?:;[^,]*)*;base64,(.+)$", re.DOTALL)

DUBBING_GENERATE_SCHEMA: Dict[str, Any] = {
    "name": "dubbing_generate",
    "description": (
        "Generate dubbing/narration audio via platform Doubao TTS "
        "(旁白/解说/角色台词). Prefer setting output_path based on project "
        "context (e.g. outputs/dubbing/scene1.mp3). Use for scripted voice-over "
        "and character lines — not for casual message read-aloud. "
        "When the user asks which voices / tones / 音色 / 语气 are available, "
        "call dubbing_list_voices instead — do NOT search the filesystem or "
        "models_dev_cache.json. Voice groups include 童声/少儿、动画角色、旁白/"
        "讲述、温暖女声、少年男声、英语教学; tone presets include 开心/悲伤/"
        "害怕/生气/惊讶/温柔/神秘/着急."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "text": {
                "type": "string",
                "description": "Required narration / dialogue text to synthesize.",
            },
            "voice": {
                "type": "string",
                "description": (
                    "Optional Doubao voice id (from dubbing_list_voices). "
                    "Examples: zh_female_xiaoxue_uranus_bigtts (儿童绘本), "
                    "zh_female_yingyujiaoxue_uranus_bigtts (Tina老师), "
                    "zh_male_sunwukong_uranus_bigtts (猴哥)."
                ),
            },
            "speed": {
                "type": "number",
                "description": "Optional speech rate (typical 0.8 / 1.0 / 1.2).",
            },
            "instruction": {
                "type": "string",
                "description": (
                    "Optional performance / style instruction "
                    "(tone, emotion, pacing). Prefer presets from "
                    "dubbing_list_voices.instructionPresets."
                ),
            },
            "output_path": {
                "type": "string",
                "description": (
                    "Optional destination path under the current working "
                    "directory. Defaults to outputs/dubbing/<timestamp>.mp3."
                ),
            },
        },
        "required": ["text"],
    },
}

DUBBING_LIST_VOICES_SCHEMA: Dict[str, Any] = {
    "name": "dubbing_list_voices",
    "description": (
        "List platform dubbing voices (grouped) and tone/instruction presets. "
        "Call this when the user asks what 音色 / voices / 语气 the dubbing "
        "feature supports. Do not invent voice ids and do not search local "
        "project files for catalogs."
    ),
    "parameters": {
        "type": "object",
        "properties": {},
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


def _strip_proxy_to_origin(url: str) -> str:
    cleaned = str(url or "").strip().rstrip("/")
    if not cleaned:
        return ""
    if cleaned.endswith(_PROXY_SUFFIX):
        return cleaned[: -len(_PROXY_SUFFIX)].rstrip("/")
    # Tolerate accidental trailing path fragments after the proxy prefix.
    marker = _PROXY_SUFFIX + "/"
    idx = cleaned.find(marker)
    if idx >= 0:
        return cleaned[:idx].rstrip("/")
    return cleaned


def _resolve_backend_base_url(org: Optional[Dict[str, Any]] = None) -> str:
    env_url = str(os.environ.get("VIBE_BACKEND_URL") or "").strip().rstrip("/")
    if env_url:
        return env_url

    runtime = org if org is not None else _load_org_runtime()
    for key in ("backendBaseUrl", "backendUrl"):
        candidate = str(runtime.get(key) or "").strip().rstrip("/")
        if candidate:
            return candidate

    proxy = str(runtime.get("proxyBaseUrl") or "").strip()
    origin = _strip_proxy_to_origin(proxy)
    return origin


def _resolve_credentials() -> Dict[str, str]:
    org = _load_org_runtime()
    token = str(org.get("token") or "").strip()
    base_url = _resolve_backend_base_url(org)
    return {
        "token": token,
        "base_url": base_url,
        "source": "platform" if token and base_url else "",
    }


def _check_dubbing_available() -> bool:
    org = _load_org_runtime()
    token = str(org.get("token") or "").strip()
    if not token:
        return False
    if org.get("dubbingAvailable") is False:
        return False
    return bool(_resolve_backend_base_url(org))


def _http_json(url: str, *, token: str, body: Dict[str, Any], timeout: int = 180) -> Dict[str, Any]:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Authorization": f"Bearer {token}",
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
            err = parsed.get("error")
            if isinstance(err, dict):
                message = (
                    parsed.get("message")
                    or err.get("message")
                    or detail
                )
            else:
                message = parsed.get("message") or err or detail
        except json.JSONDecodeError:
            message = detail or str(exc)
        raise RuntimeError(message) from exc


def _http_get_json(url: str, *, token: str, timeout: int = 30) -> Dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        },
        method="GET",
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
            err = parsed.get("error")
            if isinstance(err, dict):
                message = parsed.get("message") or err.get("message") or detail
            else:
                message = parsed.get("message") or err or detail
        except json.JSONDecodeError:
            message = detail or str(exc)
        raise RuntimeError(message) from exc


# Mirrors apps/backend TtsVoiceCatalog groups — used when /api/tts/voices is unreachable.
_FALLBACK_VOICE_GROUPS: list[Dict[str, Any]] = [
    {
        "group": "童声 / 少儿",
        "voices": [
            {"id": "zh_female_xiaoxue_uranus_bigtts", "label": "儿童绘本 2.0"},
            {"id": "saturn_zh_female_keainvsheng_tob", "label": "可爱女生"},
            {"id": "saturn_zh_female_tiaopigongzhu_tob", "label": "调皮公主"},
            {"id": "saturn_zh_male_shuanglangshaonian_tob", "label": "爽朗少年"},
            {"id": "saturn_zh_male_tiancaitongzhuo_tob", "label": "天才同桌"},
            {"id": "zh_male_tiancaitongsheng_mars_bigtts", "label": "天才童声"},
            {"id": "zh_male_naiqimengwa_mars_bigtts", "label": "奶气萌娃"},
            {"id": "zh_female_shaoergushi_mars_bigtts", "label": "少儿故事"},
        ],
    },
    {
        "group": "动画角色",
        "voices": [
            {"id": "zh_female_peiqi_uranus_bigtts", "label": "佩奇猪 2.0"},
            {"id": "zh_male_sunwukong_uranus_bigtts", "label": "猴哥 2.0"},
            {"id": "zh_female_mizai_uranus_bigtts", "label": "黑猫侦探社咪仔 2.0"},
            {"id": "zh_male_xionger_mars_bigtts", "label": "熊二"},
            {"id": "zh_female_yingtaowanzi_mars_bigtts", "label": "樱桃丸子"},
            {"id": "zh_male_dongmanhaimian_mars_bigtts", "label": "亮嗓萌仔"},
        ],
    },
    {
        "group": "旁白 / 讲述",
        "voices": [
            {"id": "zh_female_cancan_uranus_bigtts", "label": "知性灿灿 2.0"},
            {"id": "zh_female_tianmeixiaoyuan_uranus_bigtts", "label": "甜美小源 2.0"},
            {"id": "zh_female_linjianvhai_uranus_bigtts", "label": "邻家女孩 2.0"},
            {"id": "zh_male_shaonianzixin_uranus_bigtts", "label": "少年梓辛 2.0"},
            {"id": "zh_male_dayi_uranus_bigtts", "label": "大壹 2.0"},
            {"id": "zh_female_liuchangnv_uranus_bigtts", "label": "流畅女声 2.0"},
        ],
    },
    {
        "group": "温暖女声",
        "voices": [
            {"id": "zh_female_xiaohe_uranus_bigtts", "label": "小何 2.0"},
            {"id": "zh_female_qingxinnvsheng_uranus_bigtts", "label": "清新女声 2.0"},
            {"id": "zh_female_tianmeitaozi_uranus_bigtts", "label": "甜美桃子 2.0"},
            {"id": "zh_female_shuangkuaisisi_uranus_bigtts", "label": "爽快思思 2.0"},
            {"id": "zh_female_kefunvsheng_uranus_bigtts", "label": "暖阳女声 2.0"},
        ],
    },
    {
        "group": "少年男声",
        "voices": [
            {"id": "zh_male_taocheng_uranus_bigtts", "label": "小天 2.0"},
            {"id": "zh_male_m191_uranus_bigtts", "label": "云舟 2.0"},
            {"id": "zh_male_liufei_uranus_bigtts", "label": "刘飞 2.0"},
        ],
    },
    {
        "group": "英语教学",
        "voices": [
            {"id": "zh_female_yingyujiaoxue_uranus_bigtts", "label": "Tina老师 2.0"},
            {"id": "en_male_tim_uranus_bigtts", "label": "Tim 2.0"},
            {"id": "en_female_dacey_uranus_bigtts", "label": "Dacey 2.0"},
        ],
    },
]

_FALLBACK_INSTRUCTION_PRESETS: list[Dict[str, str]] = [
    {"label": "开心", "value": "用开心兴奋的语气说"},
    {"label": "悲伤", "value": "用悲伤难过的语气说"},
    {"label": "害怕", "value": "用害怕颤抖的语气说"},
    {"label": "生气", "value": "用生气的语气说"},
    {"label": "惊讶", "value": "用惊讶的语气说"},
    {"label": "温柔", "value": "用温柔亲切的语气说"},
    {"label": "神秘", "value": "用神秘悄悄话的语气说"},
    {"label": "着急", "value": "用着急焦虑的语气说"},
]


def _fallback_voices_payload() -> Dict[str, Any]:
    return {
        "success": True,
        "source": "fallback",
        "defaultVoice": "zh_female_xiaoxue_uranus_bigtts",
        "groups": _FALLBACK_VOICE_GROUPS,
        "instructionPresets": _FALLBACK_INSTRUCTION_PRESETS,
        "live": False,
    }


def _handle_dubbing_list_voices(_args: Dict[str, Any], **_kwargs: Any) -> str:
    creds = _resolve_credentials()
    if not creds.get("token") or not creds.get("base_url"):
        payload = _fallback_voices_payload()
        payload["warning"] = "未登录平台账号，返回内置音色清单。"
        return json.dumps(payload, ensure_ascii=False)

    voices_url = f"{creds['base_url'].rstrip('/')}/api/tts/voices"
    try:
        response = _http_get_json(voices_url, token=creds["token"])
    except Exception as exc:  # noqa: BLE001
        logger.warning("dubbing_list_voices fetch failed: %s", exc)
        payload = _fallback_voices_payload()
        payload["warning"] = f"拉取平台音色失败，返回内置清单：{exc}"
        return json.dumps(payload, ensure_ascii=False)

    groups = response.get("groups")
    if not isinstance(groups, list) or not groups:
        payload = _fallback_voices_payload()
        payload["warning"] = "平台返回空音色列表，返回内置清单。"
        return json.dumps(payload, ensure_ascii=False)

    presets = response.get("instructionPresets")
    if not isinstance(presets, list):
        presets = _FALLBACK_INSTRUCTION_PRESETS

    return json.dumps(
        {
            "success": True,
            "source": "platform",
            "defaultVoice": response.get("defaultVoice") or "zh_female_xiaoxue_uranus_bigtts",
            "groups": groups,
            "voices": response.get("voices") if isinstance(response.get("voices"), list) else [],
            "instructionPresets": presets,
            "live": bool(response.get("live")),
        },
        ensure_ascii=False,
    )

def _decode_data_url(data_url: str) -> Tuple[bytes, str]:
    text = str(data_url or "").strip()
    match = _DATA_URL_RE.match(text)
    if not match:
        raise ValueError("response dataUrl is not a base64 data URL")
    mime = (match.group(1) or "audio/mpeg").strip() or "audio/mpeg"
    raw = base64.b64decode(match.group(2), validate=False)
    if not raw:
        raise ValueError("decoded audio is empty")
    return raw, mime


def _resolve_output_path(output_path: Optional[str]) -> Path:
    cwd = Path(os.getcwd()).resolve()
    raw = str(output_path or "").strip()
    if not raw:
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        return cwd / "outputs" / "dubbing" / f"{ts}.mp3"

    candidate = Path(raw).expanduser()
    if not candidate.is_absolute():
        candidate = cwd / candidate
    resolved = candidate.resolve()
    try:
        resolved.relative_to(cwd)
    except ValueError as exc:
        raise ValueError("output_path must stay under the current working directory") from exc
    return resolved


def _relpath_if_possible(path: Path) -> str:
    cwd = Path(os.getcwd()).resolve()
    try:
        return str(path.resolve().relative_to(cwd))
    except ValueError:
        return str(path)


def _error_response(
    *,
    error: str,
    error_type: str = "provider_error",
    provider: str = "doubao",
) -> Dict[str, Any]:
    return {
        "success": False,
        "path": None,
        "host_audio": None,
        "error": error,
        "error_type": error_type,
        "provider": provider,
    }


def _handle_dubbing_generate(args: Dict[str, Any], **_kwargs: Any) -> str:
    text = str(args.get("text") or "").strip()
    if not text:
        return json.dumps(
            _error_response(error="text is required", error_type="invalid_argument"),
            ensure_ascii=False,
        )

    voice = str(args.get("voice") or "").strip()
    instruction = str(args.get("instruction") or "").strip()
    speed_raw = args.get("speed")
    output_path_arg = args.get("output_path")

    try:
        out_path = _resolve_output_path(
            None if output_path_arg is None else str(output_path_arg)
        )
    except ValueError as exc:
        return json.dumps(
            _error_response(error=str(exc), error_type="invalid_argument"),
            ensure_ascii=False,
        )

    creds = _resolve_credentials()
    if not creds.get("token") or not creds.get("base_url"):
        return json.dumps(
            _error_response(
                error="配音能力未配置。机构用户请登录平台账号后重试。",
                error_type="missing_credentials",
            ),
            ensure_ascii=False,
        )

    body: Dict[str, Any] = {
        "text": text,
        "purpose": "dubbing",
    }
    if voice:
        body["voice"] = voice
    if instruction:
        body["instruction"] = instruction
    if speed_raw is not None and str(speed_raw).strip() != "":
        try:
            body["speed"] = float(speed_raw)
        except (TypeError, ValueError):
            return json.dumps(
                _error_response(error="speed must be a number", error_type="invalid_argument"),
                ensure_ascii=False,
            )

    speak_url = f"{creds['base_url'].rstrip('/')}/api/tts/speak"
    try:
        response = _http_json(speak_url, token=creds["token"], body=body)
    except Exception as exc:  # noqa: BLE001
        logger.error("doubao dubbing speak failed: %s", exc, exc_info=True)
        return json.dumps(
            _error_response(error=f"配音生成失败: {exc}", error_type="api_error"),
            ensure_ascii=False,
        )

    if response.get("ok") is False:
        return json.dumps(
            _error_response(
                error=str(response.get("message") or response.get("error") or "TTS speak failed"),
                error_type="api_error",
                provider=str(response.get("provider") or "doubao"),
            ),
            ensure_ascii=False,
        )

    data_url = str(
        response.get("dataUrl")
        or response.get("audioDataUrl")
        or response.get("data_url")
        or ""
    ).strip()
    if not data_url:
        return json.dumps(
            _error_response(error="TTS 响应中没有音频 dataUrl", error_type="empty_response"),
            ensure_ascii=False,
        )

    try:
        audio_bytes, mime_from_url = _decode_data_url(data_url)
    except Exception as exc:  # noqa: BLE001
        return json.dumps(
            _error_response(error=f"无法解码音频: {exc}", error_type="decode_error"),
            ensure_ascii=False,
        )

    mime_type = str(response.get("mimeType") or mime_from_url or "audio/mpeg").strip()
    provider = str(response.get("provider") or "doubao").strip() or "doubao"

    try:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(audio_bytes)
    except Exception as exc:  # noqa: BLE001
        logger.error("could not write dubbing audio: %s", exc, exc_info=True)
        return json.dumps(
            _error_response(error=f"写入音频失败: {exc}", error_type="io_error"),
            ensure_ascii=False,
        )

    abs_path = str(out_path.resolve())
    payload = {
        "success": True,
        "path": _relpath_if_possible(out_path),
        "host_audio": abs_path,
        "voice": voice or None,
        "provider": provider,
        "mime_type": mime_type,
    }
    return json.dumps(payload, ensure_ascii=False)


def register(ctx: Any) -> None:
    ctx.register_tool(
        name="dubbing_generate",
        toolset="dubbing_gen",
        schema=DUBBING_GENERATE_SCHEMA,
        handler=_handle_dubbing_generate,
        check_fn=_check_dubbing_available,
        emoji="🎙️",
    )
    ctx.register_tool(
        name="dubbing_list_voices",
        toolset="dubbing_gen",
        schema=DUBBING_LIST_VOICES_SCHEMA,
        handler=_handle_dubbing_list_voices,
        check_fn=_check_dubbing_available,
        emoji="🔊",
    )
