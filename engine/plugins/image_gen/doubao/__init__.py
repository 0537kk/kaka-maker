"""
Doubao / Volcengine Ark Seedream image generation.

OpenAI-compatible ``POST {base_url}/images/generations`` — same protocol as
ai-storyboard's ``DoubaoProvider._generate_image_impl``.

Org students route through the Java platform proxy:
``~/.vibe-coding/vibe-org-runtime.json`` (written by the desktop on login)
supplies ``proxyBaseUrl`` + JWT ``token``.
"""

from __future__ import annotations

import base64
import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from agent.image_gen_provider import (
    DEFAULT_ASPECT_RATIO,
    ImageGenProvider,
    error_response,
    normalize_reference_images,
    resolve_aspect_ratio,
    save_b64_image,
    save_url_image,
    success_response,
)

logger = logging.getLogger(__name__)

_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3"
_DEFAULT_MODEL = "doubao-seedream-4-0"

_ASPECT_SIZES = {
    "landscape": "2848x1600",
    "square": "2048x2048",
    "portrait": "1600x2848",
    "4:3": "2304x1728",
    "3:4": "1728x2304",
}

_SIZE_MAP = {
    "1024x1024": "2048x2048",
    "1280x720": "2848x1600",
    "720x1280": "1600x2848",
    "1024x768": "2304x1728",
    "768x1024": "1728x2304",
}

_MIME_BY_EXT = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
    "bmp": "image/bmp",
    "tiff": "image/tiff",
    "tif": "image/tiff",
}

_MAX_REFERENCE_BYTES = 10 * 1024 * 1024


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME", str(Path.home() / ".vibe-coding"))).expanduser()


def _load_image_gen_config() -> Dict[str, Any]:
    try:
        from hermes_cli.config import load_config

        cfg = load_config()
        section = cfg.get("image_gen") if isinstance(cfg, dict) else None
        return section if isinstance(section, dict) else {}
    except Exception as exc:  # noqa: BLE001
        logger.debug("could not load image_gen config: %s", exc)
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
    if org.get("token") and org.get("proxyBaseUrl"):
        return {
            "api_key": str(org["token"]),
            "base_url": str(org["proxyBaseUrl"]).rstrip("/"),
            "model": str(org.get("imageModel") or _DEFAULT_MODEL),
            "source": "platform",
        }

    cfg = _load_image_gen_config()
    scoped = cfg.get("doubao") if isinstance(cfg.get("doubao"), dict) else {}
    api_key = (
        (scoped.get("api_key") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_IMAGE_API_KEY")
        or os.environ.get("DOUBAO_API_KEY")
        or ""
    )
    base_url = (
        (scoped.get("base_url") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_IMAGE_BASE_URL")
        or os.environ.get("DOUBAO_BASE_URL")
        or _DEFAULT_BASE
    )
    model = (
        (scoped.get("model") if isinstance(scoped, dict) else None)
        or os.environ.get("VIBE_IMAGE_MODEL")
        or os.environ.get("DOUBAO_IMAGE_ENDPOINT")
        or _DEFAULT_MODEL
    )
    return {
        "api_key": str(api_key).strip(),
        "base_url": str(base_url).strip().rstrip("/"),
        "model": str(model).strip(),
        "source": "direct",
    }


def _resolve_size(aspect: str, explicit: Optional[str] = None) -> str:
    if explicit and str(explicit).strip():
        raw = str(explicit).strip()
        return _SIZE_MAP.get(raw, raw)
    return _ASPECT_SIZES.get(aspect, _ASPECT_SIZES["square"])


def _normalize_image_source(source: str) -> str:
    value = str(source or "").strip()
    if value.startswith("@image:"):
        value = value[len("@image:") :].strip()
    if value.startswith("file://"):
        value = value[len("file://") :]
    return os.path.expanduser(value)


def _to_seedream_image_ref(source: str) -> str:
    """Seedream accepts HTTPS URLs or base64 data URIs — not bare local paths."""
    value = _normalize_image_source(source)
    if not value:
        raise ValueError("参考图为空")
    lower = value.lower()
    if lower.startswith(("http://", "https://", "data:")):
        return value

    path = Path(value)
    if not path.is_file():
        raise ValueError(f"参考图不存在或不可读: {value}")

    raw = path.read_bytes()
    if len(raw) > _MAX_REFERENCE_BYTES:
        raise ValueError(f"参考图过大（>{_MAX_REFERENCE_BYTES // (1024 * 1024)}MB）: {value}")

    ext = path.suffix.lstrip(".").lower() or "png"
    if ext == "jpg":
        ext = "jpeg"
    mime = _MIME_BY_EXT.get(ext, f"image/{ext}")
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _encode_reference_images(refs: List[str]) -> List[str]:
    return [_to_seedream_image_ref(ref) for ref in refs]


class DoubaoImageGenProvider(ImageGenProvider):
    """Seedream via Volcengine Ark or Vibe Java platform proxy."""

    @property
    def name(self) -> str:
        return "doubao"

    @property
    def display_name(self) -> str:
        return "豆包 Seedream"

    def is_available(self) -> bool:
        catalog = _org_available_models("availableImageModels")
        if catalog is not None and len(catalog) == 0:
            return False
        creds = _resolve_credentials()
        return bool(creds.get("api_key") and creds.get("base_url"))

    def list_models(self) -> List[Dict[str, Any]]:
        catalog = _org_available_models("availableImageModels")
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
                        "speed": "~10-30s",
                        "strengths": "中文 prompt 友好，适合少儿创作",
                    }
                )
            return models
        return [
            {
                "id": "doubao-seedream-4-0",
                "display": "豆包 Seedream 4.0",
                "speed": "~10-30s",
                "strengths": "中文 prompt 友好，适合少儿创作",
            },
            {
                "id": "doubao-seedream-4-5",
                "display": "豆包 Seedream 4.5",
                "speed": "~10-30s",
                "strengths": "更高质量，细节更丰富",
            },
            {
                "id": "doubao-seedream-5-0-lite",
                "display": "豆包 Seedream 5.0 Lite",
                "speed": "~10-30s",
                "strengths": "新一代轻量模型，速度与质量平衡",
            },
        ]

    def default_model(self) -> Optional[str]:
        return _resolve_credentials().get("model") or _DEFAULT_MODEL

    def get_setup_schema(self) -> Dict[str, Any]:
        return {
            "name": "豆包 Seedream",
            "badge": "platform",
            "tag": "火山方舟 Seedream；机构用户走平台代理，无需本地 Key",
            "env_vars": [
                {
                    "key": "DOUBAO_API_KEY",
                    "prompt": "火山方舟 API Key（直连调试用）",
                    "url": "https://console.volcengine.com/ark",
                },
            ],
        }

    def capabilities(self) -> Dict[str, Any]:
        return {"modalities": ["text", "image"], "max_reference_images": 14}

    def generate(
        self,
        prompt: str,
        aspect_ratio: str = DEFAULT_ASPECT_RATIO,
        *,
        image_url: Optional[str] = None,
        reference_image_urls: Optional[List[str]] = None,
        **kwargs: Any,
    ) -> Dict[str, Any]:
        prompt = (prompt or "").strip()
        aspect = resolve_aspect_ratio(aspect_ratio)
        if not prompt:
            return error_response(
                error="Prompt is required",
                error_type="invalid_argument",
                provider="doubao",
                aspect_ratio=aspect,
            )

        creds = _resolve_credentials()
        api_key = creds.get("api_key", "")
        base_url = creds.get("base_url", "")
        if not api_key or not base_url:
            return error_response(
                error="豆包生图未配置。机构用户请登录；开发者请设置 DOUBAO_API_KEY。",
                error_type="missing_api_key",
                provider="doubao",
                aspect_ratio=aspect,
            )

        model = str(kwargs.get("model") or creds.get("model") or _DEFAULT_MODEL)
        size = _resolve_size(aspect, kwargs.get("size"))

        extra: Dict[str, Any] = {}
        watermark = kwargs.get("watermark")
        extra["watermark"] = watermark if watermark is not None else True

        refs: List[str] = []
        if image_url:
            refs.append(str(image_url))
        refs.extend(normalize_reference_images(reference_image_urls) or [])
        for ref in kwargs.get("reference_images") or []:
            refs.append(str(ref))
        if refs:
            try:
                extra["image"] = _encode_reference_images(refs[:14])
            except (OSError, ValueError) as exc:
                return error_response(
                    error=f"无法读取参考图: {exc}",
                    error_type="io_error",
                    provider="doubao",
                    aspect_ratio=aspect,
                )
            extra["sequential_image_generation"] = "disabled"

        modality = "image" if refs else "text"

        try:
            import openai
        except ImportError:
            return error_response(
                error="openai package not installed",
                error_type="missing_dependency",
                provider="doubao",
                aspect_ratio=aspect,
            )

        client = openai.OpenAI(api_key=api_key, base_url=base_url)

        try:
            response = client.images.generate(
                model=model,
                prompt=prompt,
                size=size,
                response_format=kwargs.get("response_format", "url"),
                extra_body=extra,
            )
        except Exception as exc:  # noqa: BLE001
            logger.error("doubao image gen failed: %s", exc, exc_info=True)
            return error_response(
                error=f"豆包生图失败: {exc}",
                error_type="api_error",
                provider="doubao",
                model=model,
                prompt=prompt,
                aspect_ratio=aspect,
            )

        data = getattr(response, "data", None) or []
        if not data:
            return error_response(
                error="豆包返回空图片",
                error_type="empty_response",
                provider="doubao",
                model=model,
                prompt=prompt,
                aspect_ratio=aspect,
            )

        first = data[0]
        url = getattr(first, "url", None)
        b64 = getattr(first, "b64_json", None)
        if b64:
            saved = save_b64_image(b64, prefix="doubao_gen")
            image_ref = str(saved)
        elif url:
            try:
                saved = save_url_image(str(url), prefix="doubao_gen")
                image_ref = str(saved)
            except Exception as exc:  # noqa: BLE001
                logger.warning("could not cache doubao url %s: %s", url, exc)
                image_ref = str(url)
        else:
            return error_response(
                error="豆包响应无 url / b64_json",
                error_type="empty_response",
                provider="doubao",
                model=model,
                prompt=prompt,
                aspect_ratio=aspect,
            )

        return success_response(
            image=image_ref,
            model=model,
            prompt=prompt,
            aspect_ratio=aspect,
            provider="doubao",
            modality=modality,
            extra={"size": size, "source": creds.get("source", "")},
        )


def register(ctx: Any) -> None:
    ctx.register_image_gen_provider(DoubaoImageGenProvider())
