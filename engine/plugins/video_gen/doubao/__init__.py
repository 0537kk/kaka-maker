"""
Doubao / Volcengine Ark Seedance video generation.

Async ``POST {base_url}/contents/generations/tasks`` with polling via the
platform proxy:

    POST {videoProxyBaseUrl}/generations?wait=true
    GET  {videoProxyBaseUrl}/generations/{task_id}

Supports text-to-video, first-frame image-to-video, first/last-frame, and
reference-image modes (reference requires Seedance 2.0 upstream).
"""

from __future__ import annotations

import base64
import json
import logging
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from agent.image_gen_provider import normalize_reference_images
from agent.video_gen_provider import (
    DEFAULT_ASPECT_RATIO,
    DEFAULT_RESOLUTION,
    VideoGenProvider,
    error_response,
    save_bytes_video,
    success_response,
)
from agent.ssl_verify import urllib_ssl_context

logger = logging.getLogger(__name__)

_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3"
_DEFAULT_MODEL = "doubao-seedance-1.5-pro"

_MIME_BY_EXT = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
    "bmp": "image/bmp",
}

_MAX_REFERENCE_BYTES = 10 * 1024 * 1024
_POLL_INTERVAL_SEC = 5
_MAX_WAIT_SEC = 600


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".vibe-coding"))).expanduser()


def _load_video_gen_config() -> Dict[str, Any]:
    try:
        from hermes_cli.config import load_config

        cfg = load_config()
        section = cfg.get("video_gen") if isinstance(cfg, dict) else None
        return section if isinstance(section, dict) else {}
    except Exception as exc:  # noqa: BLE001
        logger.debug("could not load video_gen config: %s", exc)
        return {}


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
    video_base = str(org.get("videoProxyBaseUrl") or "").strip().rstrip("/")
    if org.get("token") and video_base:
        return {
            "api_key": str(org["token"]),
            "base_url": video_base,
            "model": str(org.get("videoModel") or _DEFAULT_MODEL),
            "source": "platform",
        }

    cfg = _load_video_gen_config()
    scoped = cfg.get("doubao") if isinstance(cfg.get("doubao"), dict) else {}
    api_key = (
        (scoped.get("api_key") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_VIDEO_API_KEY")
        or os.environ.get("DOUBAO_API_KEY")
        or ""
    )
    base_url = (
        (scoped.get("base_url") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_VIDEO_BASE_URL")
        or os.environ.get("DOUBAO_BASE_URL")
        or _DEFAULT_BASE
    )
    model = (
        (scoped.get("model") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_VIDEO_MODEL")
        or os.environ.get("DOUBAO_VIDEO_ENDPOINT")
        or _DEFAULT_MODEL
    )
    return {
        "api_key": str(api_key).strip(),
        "base_url": str(base_url).strip().rstrip("/"),
        "model": str(model).strip(),
        "source": "direct",
    }


def _normalize_image_source(source: str) -> str:
    value = str(source or "").strip()
    if value.startswith("@image:"):
        value = value[len("@image:") :].strip()
    if value.startswith("file://"):
        value = value[len("file://") :]
    return os.path.expanduser(value)


def _to_seedance_image_ref(source: str) -> str:
    value = _normalize_image_source(source)
    if not value:
        raise ValueError("图片为空")
    lower = value.lower()
    if lower.startswith(("http://", "https://", "data:")):
        return value

    path = Path(value)
    if not path.is_file():
        raise ValueError(f"图片不存在或不可读: {value}")

    raw = path.read_bytes()
    if len(raw) > _MAX_REFERENCE_BYTES:
        raise ValueError(f"图片过大（>{_MAX_REFERENCE_BYTES // (1024 * 1024)}MB）: {value}")

    ext = path.suffix.lstrip(".").lower() or "png"
    if ext == "jpg":
        ext = "jpeg"
    mime = _MIME_BY_EXT.get(ext, f"image/{ext}")
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _encode_images(sources: List[str]) -> List[str]:
    return [_to_seedance_image_ref(src) for src in sources]


def _build_content(
    prompt: str,
    *,
    image_url: Optional[str],
    last_frame_url: Optional[str],
    reference_image_urls: Optional[List[str]],
) -> Tuple[List[Dict[str, Any]], str]:
    content: List[Dict[str, Any]] = []
    if prompt:
        content.append({"type": "text", "text": prompt})

    refs = list(reference_image_urls or [])
    first = str(image_url or "").strip()
    last = str(last_frame_url or "").strip()

    if first and last:
        content.append(
            {
                "type": "image_url",
                "image_url": {"url": _to_seedance_image_ref(first)},
                "role": "first_frame",
            }
        )
        content.append(
            {
                "type": "image_url",
                "image_url": {"url": _to_seedance_image_ref(last)},
                "role": "last_frame",
            }
        )
        return content, "first_last"

    if first and not refs:
        content.append(
            {
                "type": "image_url",
                "image_url": {"url": _to_seedance_image_ref(first)},
                "role": "first_frame",
            }
        )
        return content, "image"

    if refs:
        for ref in refs[:9]:
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": _to_seedance_image_ref(ref)},
                    "role": "reference_image",
                }
            )
        return content, "reference"

    return content, "text"


def _http_json(
    method: str,
    url: str,
    *,
    api_key: str,
    body: Optional[Dict[str, Any]] = None,
    timeout: int = 120,
) -> Dict[str, Any]:
    data = None
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
    }
    if body is not None:
        data = json.dumps(body).encode("utf-8")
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
            message = parsed.get("error", {}).get("message") or parsed.get("message") or detail
        except json.JSONDecodeError:
            message = detail or str(exc)
        raise RuntimeError(message) from exc


def _platform_request(
    creds: Dict[str, str],
    payload: Dict[str, Any],
    *,
    wait: bool,
) -> Dict[str, Any]:
    base = creds["base_url"].rstrip("/")
    if "/contents/generations/tasks" in base or base.endswith("/api/v3"):
        # Direct Ark — create then poll upstream path
        create_url = f"{base.rstrip('/')}/contents/generations/tasks"
        created = _http_json("POST", create_url, api_key=creds["api_key"], body=payload)
        task_id = str(created.get("id") or "")
        if not task_id:
            return created
        deadline = time.time() + _MAX_WAIT_SEC
        while time.time() < deadline:
            task = _http_json(
                "GET",
                f"{base.rstrip('/')}/contents/generations/tasks/{task_id}",
                api_key=creds["api_key"],
            )
            status = str(task.get("status") or "")
            if status in {"succeeded", "failed", "expired", "cancelled"}:
                return task
            time.sleep(_POLL_INTERVAL_SEC)
        raise RuntimeError("视频生成超时")

    query = "?wait=true" if wait else ""
    return _http_json(
        "POST",
        f"{base}/generations{query}",
        api_key=creds["api_key"],
        body=payload,
        timeout=_MAX_WAIT_SEC + 30,
    )


def _download_video(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "vibe-hermes-agent/1.0"})
    with urllib.request.urlopen(req, timeout=180, context=urllib_ssl_context()) as resp:
        raw = resp.read()
    saved = save_bytes_video(raw, prefix="doubao_video")
    return str(saved)


class DoubaoVideoGenProvider(VideoGenProvider):
    """Seedance via Volcengine Ark or Vibe Java platform proxy."""

    @property
    def name(self) -> str:
        return "doubao"

    @property
    def display_name(self) -> str:
        return "豆包 Seedance"

    def is_available(self) -> bool:
        catalog = _org_available_models("availableVideoModels")
        if catalog is not None and len(catalog) == 0:
            return False
        creds = _resolve_credentials()
        return bool(creds.get("api_key") and creds.get("base_url"))

    def list_models(self) -> List[Dict[str, Any]]:
        catalog = _org_available_models("availableVideoModels")
        if catalog is not None:
            models: List[Dict[str, Any]] = []
            for row in catalog:
                if not isinstance(row, dict):
                    continue
                model_id = str(row.get("id") or "").strip()
                if not model_id:
                    continue
                models.append(
                    {
                        "id": model_id,
                        "display": str(row.get("label") or model_id),
                        "speed": "~1-5min",
                        "strengths": "文生视频、首帧/首尾帧、参考图",
                        "modalities": ["text", "image", "reference", "first_last"],
                    }
                )
            return models
        return [
            {
                "id": "doubao-seedance-1.5-pro",
                "display": "豆包 Seedance 1.5 Pro",
                "speed": "~1-5min",
                "strengths": "文生视频、首帧/首尾帧",
                "modalities": ["text", "image", "first_last"],
            },
            {
                "id": "doubao-seedance-2.0-mini",
                "display": "豆包 Seedance 2.0 Mini",
                "speed": "~1-3min",
                "strengths": "性价比、文生视频",
                "modalities": ["text", "image", "reference", "first_last"],
            },
            {
                "id": "doubao-seedance-2.0",
                "display": "豆包 Seedance 2.0",
                "speed": "~1-5min",
                "strengths": "高质量、参考图、多分辨率",
                "modalities": ["text", "image", "reference", "first_last"],
            },
            {
                "id": "doubao-seedance-2.0-fast",
                "display": "豆包 Seedance 2.0 Fast",
                "speed": "~30s-2min",
                "strengths": "快速生成",
                "modalities": ["text", "image", "reference", "first_last"],
            },
        ]

    def default_model(self) -> Optional[str]:
        return _resolve_credentials().get("model") or _DEFAULT_MODEL

    def get_setup_schema(self) -> Dict[str, Any]:
        return {
            "name": "豆包 Seedance",
            "badge": "platform",
            "tag": "火山方舟 Seedance；机构用户走平台代理，无需本地 Key",
            "env_vars": [
                {
                    "key": "DOUBAO_API_KEY",
                    "prompt": "火山方舟 API Key（直连调试用）",
                    "url": "https://console.volcengine.com/ark",
                },
            ],
        }

    def capabilities(self) -> Dict[str, Any]:
        return {
            "modalities": ["text", "image", "reference", "first_last"],
            "aspect_ratios": ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
            "resolutions": ["480p", "720p", "1080p"],
            "max_duration": 15,
            "min_duration": 4,
            "supports_audio": True,
            "supports_negative_prompt": False,
            "max_reference_images": 9,
        }

    def generate(
        self,
        prompt: str,
        *,
        model: Optional[str] = None,
        image_url: Optional[str] = None,
        reference_image_urls: Optional[List[str]] = None,
        duration: Optional[int] = None,
        aspect_ratio: str = DEFAULT_ASPECT_RATIO,
        resolution: str = DEFAULT_RESOLUTION,
        negative_prompt: Optional[str] = None,
        audio: Optional[bool] = None,
        seed: Optional[int] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        prompt = (prompt or "").strip()
        if not prompt:
            return error_response(
                error="Prompt is required",
                error_type="invalid_argument",
                provider="doubao",
                aspect_ratio=aspect_ratio,
            )

        creds = _resolve_credentials()
        api_key = creds.get("api_key", "")
        base_url = creds.get("base_url", "")
        if not api_key or not base_url:
            return error_response(
                error="豆包生视频未配置。机构用户请登录；开发者请设置 DOUBAO_API_KEY。",
                error_type="missing_api_key",
                provider="doubao",
                aspect_ratio=aspect_ratio,
            )

        last_frame_url = kwargs.get("last_frame_url")
        refs = normalize_reference_images(reference_image_urls) or []
        extra_refs = kwargs.get("reference_images") or []
        for item in extra_refs:
            refs.append(str(item))

        try:
            content, modality = _build_content(
                prompt,
                image_url=image_url,
                last_frame_url=str(last_frame_url).strip() if last_frame_url else None,
                reference_image_urls=refs or None,
            )
        except (OSError, ValueError) as exc:
            return error_response(
                error=f"无法读取参考图: {exc}",
                error_type="io_error",
                provider="doubao",
                aspect_ratio=aspect_ratio,
            )

        payload: Dict[str, Any] = {
            "model": str(model or creds.get("model") or _DEFAULT_MODEL),
            "content": content,
            "ratio": aspect_ratio or "16:9",
            "resolution": resolution or DEFAULT_RESOLUTION,
            "duration": duration if duration is not None else 5,
            "watermark": kwargs.get("watermark", True),
            "generate_audio": audio if audio is not None else False,
        }
        if modality == "first_last":
            payload["return_last_frame"] = bool(kwargs.get("return_last_frame", True))
        if seed is not None:
            payload["seed"] = seed

        try:
            task = _platform_request(creds, payload, wait=True)
        except Exception as exc:  # noqa: BLE001
            logger.error("doubao video gen failed: %s", exc, exc_info=True)
            return error_response(
                error=f"豆包生视频失败: {exc}",
                error_type="api_error",
                provider="doubao",
                model=payload.get("model", ""),
                prompt=prompt,
                aspect_ratio=aspect_ratio,
            )

        status = str(task.get("status") or "")
        if status != "succeeded":
            message = task.get("message") or task.get("error") or status or "unknown"
            return error_response(
                error=f"豆包生视频未完成: {message}",
                error_type="generation_failed",
                provider="doubao",
                model=str(task.get("model") or payload.get("model") or ""),
                prompt=prompt,
                aspect_ratio=aspect_ratio,
            )

        video_url = ""
        content_node = task.get("content")
        if isinstance(content_node, dict):
            video_url = str(content_node.get("video_url") or "")
        if not video_url:
            return error_response(
                error="豆包响应无 video_url",
                error_type="empty_response",
                provider="doubao",
                model=str(task.get("model") or ""),
                prompt=prompt,
                aspect_ratio=aspect_ratio,
            )

        try:
            if video_url.startswith(("http://", "https://")):
                video_ref = _download_video(video_url)
            else:
                video_ref = video_url
        except Exception as exc:  # noqa: BLE001
            logger.warning("could not cache doubao video %s: %s", video_url, exc)
            video_ref = video_url

        return success_response(
            video=video_ref,
            model=str(task.get("model") or payload.get("model") or ""),
            prompt=prompt,
            modality=modality,
            aspect_ratio=aspect_ratio,
            duration=int(payload.get("duration") or 0),
            provider="doubao",
            extra={"source": creds.get("source", ""), "task_id": task.get("id")},
        )


def register(ctx: Any) -> None:
    ctx.register_video_gen_provider(DoubaoVideoGenProvider())
