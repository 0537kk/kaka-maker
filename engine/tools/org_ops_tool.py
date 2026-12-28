"""Institutional (org) operations toolset for AI魔法学院 desktop sessions.

Exposes permission-gated REST wrappers around the vibe-coding platform backend
(``/api/org/*``, ``/api/student/*``, ``/api/public/works/*``) so the desktop
agent can list works, inspect usage, manage classes, look up accounts, save projects
to cloud storage, and publish uploaded cloud projects to the community —
without arbitrary URL access.

Destructive mutations (unpublish, archive class, disable user, etc.) require
``confirm=true`` plus matching ``confirm_id`` / ``confirm_name``. Permanent
deletes (work purge, billing package delete, user delete) are intentionally
**not** exposed to the agent — use the admin web console instead.

Credentials come from ``$HERMES_HOME/vibe-org-runtime.json`` written by the
desktop Electron shell after login (``token`` + ``backendUrl`` + ``role``).
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from hermes_constants import get_hermes_home
from tools.registry import registry, tool_error, tool_result
from agent.ssl_verify import urllib_ssl_context

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Path whitelist — only these backend routes may be called.
# Patterns use {id} / {path} placeholders; remaining query keys are allow-listed
# per route in _ALLOWED_QUERY_KEYS.
# ---------------------------------------------------------------------------

_PATH_SPECS: List[Tuple[str, str, frozenset]] = [
    # method, path pattern, allowed query keys
    ("GET", "/api/org/billing/me/usage-overview", frozenset({"days"})),
    ("GET", "/api/org/billing/me/usage-records", frozenset({"days", "page", "pageSize"})),
    ("GET", "/api/org/billing/usage-overview", frozenset({"days"})),
    ("GET", "/api/org/billing/usage-records", frozenset({
        "days", "page", "pageSize", "userId", "modality", "model", "from", "to",
    })),
    ("GET", "/api/org/published-works", frozenset({"sort"})),
    ("GET", "/api/org/published-works/{id}", frozenset()),
    ("GET", "/api/org/published-works/favorites", frozenset()),
    ("POST", "/api/org/published-works/{id}/like", frozenset()),
    ("POST", "/api/org/published-works/{id}/favorite", frozenset()),
    ("POST", "/api/org/published-works/{id}/view", frozenset()),
    ("POST", "/api/org/published-works/{id}/unpublish", frozenset()),
    ("GET", "/api/org/me/active-lesson-prompts", frozenset()),
    ("GET", "/api/org/me/active-lesson-outcomes", frozenset()),
    ("GET", "/api/org/knowledge-bases", frozenset()),
    ("POST", "/api/org/knowledge-bases/search", frozenset()),
    ("GET", "/api/org/overview", frozenset()),
    ("GET", "/api/org/course-series", frozenset()),
    ("GET", "/api/org/course-series/{id}", frozenset()),
    ("GET", "/api/org/course-library/distill-settings", frozenset()),
    ("POST", "/api/org/course-library/distill-import", frozenset()),
    ("PUT", "/api/org/course-library/{id}/distill-content", frozenset()),
    ("PUT", "/api/org/course-library/{id}/lesson-plan", frozenset()),
    ("PUT", "/api/org/course-library/{id}/slides", frozenset()),
    ("PUT", "/api/org/course-library/{id}/outcomes", frozenset()),
    ("PUT", "/api/org/course-library/{id}", frozenset()),
    ("PUT", "/api/org/course-library/{id}/cover", frozenset()),
    ("DELETE", "/api/org/course-library/{id}/cover", frozenset()),
    ("POST", "/api/org/course-library/{id}/lessons", frozenset()),
    ("GET", "/api/org/course-library/{id}/delete-impact", frozenset()),
    ("PUT", "/api/org/course-library/lessons/{id}", frozenset()),
    ("DELETE", "/api/org/course-library/lessons/{id}", frozenset()),
    ("GET", "/api/org/course-library/lessons/{id}/delete-impact", frozenset()),
    ("GET", "/api/org/classes", frozenset()),
    ("GET", "/api/org/classes/{id}", frozenset()),
    ("POST", "/api/org/classes", frozenset()),
    ("PUT", "/api/org/classes/{id}", frozenset()),
    ("DELETE", "/api/org/classes/{id}", frozenset()),
    ("POST", "/api/org/classes/{id}/sessions/start", frozenset()),
    ("POST", "/api/org/classes/{id}/sessions/{sessionId}/end", frozenset()),
    ("POST", "/api/org/classes/{id}/members", frozenset()),
    ("DELETE", "/api/org/classes/{id}/members/{userId}", frozenset()),
    ("GET", "/api/org/users", frozenset()),
    ("POST", "/api/org/users", frozenset()),
    ("POST", "/api/org/users/batch-import", frozenset()),
    ("PUT", "/api/org/users/{id}/enabled", frozenset()),
    ("PUT", "/api/org/users/{id}/password", frozenset()),
    ("PUT", "/api/org/users/{id}/expires-at", frozenset()),
    ("GET", "/api/org/billing/packages", frozenset()),
    ("POST", "/api/org/billing/packages", frozenset()),
    ("PUT", "/api/org/billing/packages/{id}", frozenset()),
    ("PUT", "/api/org/users/{id}/billing-package", frozenset()),
    ("GET", "/api/org/hackathon/config", frozenset()),
    ("PUT", "/api/org/hackathon/campus-visibility", frozenset()),
    ("GET", "/api/org/hackathon/works", frozenset()),
    ("GET", "/api/org/hackathon/works/{id}", frozenset()),
    ("GET", "/api/org/hackathon/submissions", frozenset()),
    ("POST", "/api/org/hackathon/submissions", frozenset()),
    ("DELETE", "/api/org/hackathon/submissions/{id}", frozenset()),
    ("GET", "/api/student/cloud-storage", frozenset()),
    ("GET", "/api/student/projects", frozenset({
        "page", "pageSize", "projectType", "keyword", "uploadStatus",
    })),
    ("GET", "/api/student/projects/{id}", frozenset()),
    ("GET", "/api/student/projects/{id}/sync-versions", frozenset()),
    ("DELETE", "/api/student/projects/{id}/sync-versions/{revision}", frozenset()),
    ("GET", "/api/student/projects/{id}/site-files", frozenset({"revision"})),
    ("POST", "/api/student/projects", frozenset()),
    ("POST", "/api/student/projects/{id}/complete-upload", frozenset()),
    ("POST", "/api/student/projects/{id}/site-files/complete", frozenset()),
    ("POST", "/api/student/projects/{id}/publish", frozenset()),
    ("PUT", "/api/student/projects/{id}/content", frozenset({"remark"})),
    ("PUT", "/api/student/projects/{id}/site-files/content", frozenset({"relativePath"})),
    ("PUT", "/api/student/published-works/{id}/cover", frozenset()),
    ("GET", "/api/student/published-works", frozenset()),
    ("PUT", "/api/student/published-works/{id}", frozenset()),
    ("POST", "/api/student/published-works/{id}/republish", frozenset()),
    ("DELETE", "/api/student/published-works/{id}", frozenset()),
    ("GET", "/api/public/works/{id}/files", frozenset()),
    ("GET", "/api/public/works/{id}/files/{filePath}", frozenset()),
    ("GET", "/api/public/works/{id}/download", frozenset()),
]

_ROLE_MEMBER = frozenset({"STUDENT", "TEACHER", "ORG_ADMIN", "SUPER_ADMIN"})
_ROLE_TEACHER_PLUS = frozenset({"TEACHER", "ORG_ADMIN", "SUPER_ADMIN"})

_ID_RE = re.compile(r"^[1-9][0-9]{0,18}$")
_RELATIVE_FILE_RE = re.compile(r"^[A-Za-z0-9._\-\u4e00-\u9fff]+(?:/[A-Za-z0-9._\-\u4e00-\u9fff]+)*$")
_STUDENT_PIN_RE = re.compile(r"^\d{6}$")
_HAS_LETTER_RE = re.compile(r"[A-Za-z]")
_HAS_DIGIT_RE = re.compile(r"\d")
# Allow manually setting 123456 (matches backend AccountPasswordRules); still
# block all-same digits and similar weak PINs.
_WEAK_STUDENT_PINS = frozenset({
    "000000", "111111", "222222", "333333", "444444", "555555",
    "666666", "777777", "888888", "999999", "654321",
    "112233", "121212", "123123",
})
_MAX_SYNC_REMARK_LEN = 80
_WEAK_ACCOUNT_PASSWORDS = frozenset({
    "123456", "12345678", "123456789", "111111", "000000",
    "password", "demo123456", "qwerty123", "abc12345",
})
_HTTP_TIMEOUT_SEC = 30
_HTTP_UPLOAD_TIMEOUT_SEC = 300
_MAX_BATCH_IMPORT = 200
# Align with desktop file-tree publish (MEDIA_SYNC_MAX_BYTES) + backend MAX_PROJECT_BYTES.
_MAX_CLOUD_UPLOAD_BYTES = 100 * 1024 * 1024
_MAX_COVER_BYTES = 5 * 1024 * 1024
_COVER_MIME_BY_SUFFIX = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
_VALID_CLOUD_PROJECT_TYPES = frozenset({
    "HTML_SINGLE",
    "STATIC_SITE",
    "PYTHON_SINGLE",
    "IMAGE_SINGLE",
    "VIDEO_SINGLE",
    "MUSIC_SINGLE",
    "PODCAST_SINGLE",
    "IMAGE_GALLERY",
    "PYTHON_PROJECT",
    "ARDUINO_PROJECT",
    "OTHER_PROJECT",
})
_VALID_PUBLISH_SCOPES = frozenset({"ORG", "PLATFORM"})


def _load_org_runtime() -> Dict[str, Any]:
    runtime_path = os.environ.get("VIBE_ORG_RUNTIME_FILE", "").strip()
    if not runtime_path:
        runtime_path = str(get_hermes_home() / "vibe-org-runtime.json")
    path = Path(runtime_path).expanduser()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as exc:  # noqa: BLE001
        logger.debug("could not read org runtime %s: %s", path, exc)
        return {}


def _check_org_ops_available() -> bool:
    org = _load_org_runtime()
    token = str(org.get("token") or "").strip()
    backend = str(org.get("backendUrl") or "").strip()
    return bool(token and backend)


def _current_role() -> str:
    org = _load_org_runtime()
    role = str(org.get("role") or "STUDENT").strip().upper()
    return role if role in _ROLE_MEMBER else "STUDENT"


def _check_role(allowed: frozenset) -> Callable[[], bool]:
    """Build a check_fn that requires login + one of the allowed roles."""

    def _inner() -> bool:
        if not _check_org_ops_available():
            return False
        return _current_role() in allowed

    _inner.__name__ = f"check_org_ops_{'_'.join(sorted(r.lower() for r in allowed))}"
    return _inner


_check_member = _check_role(_ROLE_MEMBER)
_check_teacher_plus = _check_role(_ROLE_TEACHER_PLUS)


def _require_role(allowed: frozenset) -> Optional[str]:
    """Return an error JSON string if the current role is not allowed."""
    role = _current_role()
    if role not in allowed:
        return tool_error(
            f"当前角色 {role} 无权使用该操作",
            code=403,
            role=role,
            allowed=sorted(allowed),
        )
    return None


def _match_path_spec(method: str, path: str) -> Optional[Tuple[str, frozenset]]:
    method_u = method.upper()
    for spec_method, pattern, query_keys in _PATH_SPECS:
        if spec_method != method_u:
            continue
        escaped = ""
        i = 0
        while i < len(pattern):
            if pattern[i] == "{":
                j = pattern.find("}", i)
                name = pattern[i + 1 : j]
                if name == "filePath":
                    escaped += r".+"
                else:
                    escaped += r"[1-9][0-9]{0,18}"
                i = j + 1
            else:
                escaped += re.escape(pattern[i])
                i += 1
        if re.fullmatch(escaped, path):
            return pattern, query_keys
    return None


def _assert_whitelisted(method: str, path: str, query: Optional[Dict[str, Any]] = None) -> Optional[str]:
    matched = _match_path_spec(method, path)
    if matched is None:
        return tool_error("不允许访问该接口路径", code=400, path=path, method=method)
    _, allowed_keys = matched
    if query:
        unknown = [k for k in query.keys() if k not in allowed_keys]
        if unknown:
            return tool_error(
                "不允许的查询参数",
                code=400,
                unknown=unknown,
                allowed=sorted(allowed_keys),
            )
    return None


def _encode_file_path(relative_path: str) -> str:
    return "/".join(urllib.parse.quote(segment, safe="") for segment in relative_path.split("/"))


def _backend_request(
    method: str,
    path: str,
    *,
    query: Optional[Dict[str, Any]] = None,
    body: Optional[Dict[str, Any]] = None,
    text_response: bool = False,
    timeout_sec: Optional[float] = None,
) -> str:
    gate = _assert_whitelisted(method, path, query)
    if gate:
        return gate

    org = _load_org_runtime()
    token = str(org.get("token") or "").strip()
    backend = str(org.get("backendUrl") or "").strip().rstrip("/")
    if not token or not backend:
        return tool_error("未登录机构平台，请先在桌面端登录", code=401)

    qs = ""
    if query:
        items = []
        for key, value in query.items():
            if value is None or value == "":
                continue
            items.append(f"{urllib.parse.quote(str(key))}={urllib.parse.quote(str(value))}")
        if items:
            qs = "?" + "&".join(items)

    url = f"{backend}{path}{qs}"
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
    }
    data_bytes = None
    if body is not None:
        data_bytes = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method.upper())
    timeout = _HTTP_TIMEOUT_SEC if timeout_sec is None else float(timeout_sec)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=urllib_ssl_context()) as resp:
            raw = resp.read()
            status = getattr(resp, "status", 200)
            if status == 204:
                return tool_result({"success": True, "status": 204})
            if text_response:
                text = raw.decode("utf-8", errors="replace")
                # Cap large source dumps for the model context.
                if len(text) > 80_000:
                    text = text[:80_000] + "\n…(truncated)…"
                return tool_result({
                    "success": True,
                    "content": text,
                    "byteSize": len(raw),
                })
            if not raw:
                return tool_result({"success": True, "status": status})
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                return tool_result({
                    "success": True,
                    "status": status,
                    "content": raw.decode("utf-8", errors="replace")[:4000],
                })
            return tool_result({"success": True, "data": parsed})
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail_raw = exc.read().decode("utf-8", errors="replace")
            try:
                parsed_err = json.loads(detail_raw)
                if isinstance(parsed_err, dict):
                    detail = (
                        parsed_err.get("message")
                        or (parsed_err.get("error") or {}).get("message")
                        or detail_raw
                    )
                else:
                    detail = detail_raw
            except json.JSONDecodeError:
                detail = detail_raw
        except Exception:  # noqa: BLE001
            detail = str(exc)
        detail = (detail or str(exc)).strip()[:800]
        return tool_error(detail or f"HTTP {exc.code}", code=exc.code)
    except Exception as exc:  # noqa: BLE001
        return tool_error(f"请求失败: {exc}", code=502)


def _backend_request_bytes(
    method: str,
    path: str,
    *,
    query: Optional[Dict[str, Any]] = None,
    data: bytes,
    content_type: str = "application/octet-stream",
) -> str:
    gate = _assert_whitelisted(method, path, query)
    if gate:
        return gate

    org = _load_org_runtime()
    token = str(org.get("token") or "").strip()
    backend = str(org.get("backendUrl") or "").strip().rstrip("/")
    if not token or not backend:
        return tool_error("未登录机构平台，请先在桌面端登录", code=401)

    qs = ""
    if query:
        items = []
        for key, value in query.items():
            if value is None or value == "":
                continue
            items.append(f"{urllib.parse.quote(str(key))}={urllib.parse.quote(str(value))}")
        if items:
            qs = "?" + "&".join(items)

    url = f"{backend}{path}{qs}"
    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {token}",
        "Content-Type": content_type,
    }
    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    timeout = _HTTP_UPLOAD_TIMEOUT_SEC
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=urllib_ssl_context()) as resp:
            raw = resp.read()
            status = getattr(resp, "status", 200)
            if status == 204:
                return tool_result({"success": True, "status": 204})
            if not raw:
                return tool_result({"success": True, "status": status})
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                return tool_result({
                    "success": True,
                    "status": status,
                    "content": raw.decode("utf-8", errors="replace")[:4000],
                })
            return tool_result({"success": True, "data": parsed})
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail_raw = exc.read().decode("utf-8", errors="replace")
            try:
                parsed_err = json.loads(detail_raw)
                if isinstance(parsed_err, dict):
                    detail = (
                        parsed_err.get("message")
                        or (parsed_err.get("error") or {}).get("message")
                        or detail_raw
                    )
                else:
                    detail = detail_raw
            except json.JSONDecodeError:
                detail = detail_raw
        except Exception:  # noqa: BLE001
            detail = str(exc)
        detail = (detail or str(exc)).strip()[:800]
        return tool_error(detail or f"HTTP {exc.code}", code=exc.code)
    except Exception as exc:  # noqa: BLE001
        return tool_error(f"请求失败: {exc}", code=502)


def _normalize_relative_path(raw: Any, field: str = "relative_path") -> Tuple[Optional[str], Optional[str]]:
    if raw is None or str(raw).strip() == "":
        return None, tool_error(f"{field} 不能为空", code=400)
    path = str(raw).strip().replace("\\", "/").lstrip("/")
    if ".." in path.split("/"):
        return None, tool_error(f"{field} 非法", code=400)
    if not _RELATIVE_FILE_RE.fullmatch(path):
        return None, tool_error(f"{field} 格式无效", code=400)
    return path, None


def _parse_cloud_project_type(raw: Any) -> Tuple[Optional[str], Optional[str]]:
    if raw is None or str(raw).strip() == "":
        return None, tool_error("project_type 不能为空", code=400)
    value = str(raw).strip().upper()
    if value not in _VALID_CLOUD_PROJECT_TYPES:
        return None, tool_error(
            "不支持的 project_type",
            code=400,
            allowed=sorted(_VALID_CLOUD_PROJECT_TYPES),
        )
    return value, None


def _decode_upload_payload(args: dict) -> Tuple[Optional[bytes], Optional[str]]:
    """Load upload bytes from local file_path (preferred) or inline content.

    Size limit matches desktop file-tree publish / backend (100MB).
    """
    file_path = args.get("file_path") or args.get("absolute_path")
    has_file = file_path is not None and str(file_path).strip() != ""
    has_text = args.get("content") is not None
    has_b64 = args.get("content_base64") is not None
    sources = sum(1 for flag in (has_file, has_text, has_b64) if flag)
    if sources > 1:
        return None, tool_error(
            "file_path / content / content_base64 只能三选一",
            code=400,
        )
    if sources == 0:
        return None, tool_error(
            "请提供 file_path（推荐，与桌面文件树发布一致）或 content / content_base64",
            code=400,
        )

    if has_file:
        path = Path(str(file_path).strip()).expanduser()
        if not path.is_absolute():
            path = (Path.cwd() / path).resolve()
        else:
            path = path.resolve()
        if not path.is_file():
            return None, tool_error(f"本地文件不存在: {path}", code=400)
        try:
            size = path.stat().st_size
        except OSError as exc:
            return None, tool_error(f"无法读取文件: {exc}", code=400)
        if size == 0:
            return None, tool_error("上传内容不能为空", code=400)
        if size > _MAX_CLOUD_UPLOAD_BYTES:
            return None, tool_error(
                f"单文件不能超过 {_MAX_CLOUD_UPLOAD_BYTES // (1024 * 1024)}MB"
                "（与桌面发布 / 后端一致）",
                code=400,
            )
        try:
            raw = path.read_bytes()
        except OSError as exc:
            return None, tool_error(f"读取文件失败: {exc}", code=400)
    elif has_b64:
        try:
            raw = base64.b64decode(str(args["content_base64"]).strip(), validate=True)
        except Exception as exc:  # noqa: BLE001
            return None, tool_error(f"content_base64 无效: {exc}", code=400)
    else:
        raw = str(args["content"]).encode("utf-8")

    if len(raw) == 0:
        return None, tool_error("上传内容不能为空", code=400)
    if len(raw) > _MAX_CLOUD_UPLOAD_BYTES:
        return None, tool_error(
            f"单文件不能超过 {_MAX_CLOUD_UPLOAD_BYTES // (1024 * 1024)}MB"
            "（与桌面发布 / 后端一致）",
            code=400,
        )
    return raw, None


def _resolve_local_path(raw: Any) -> Optional[Path]:
    if raw is None or str(raw).strip() == "":
        return None
    path = Path(str(raw).strip()).expanduser()
    if not path.is_absolute():
        path = (Path.cwd() / path).resolve()
    else:
        path = path.resolve()
    return path


def _guess_cover_mime(path: Path) -> Optional[str]:
    return _COVER_MIME_BY_SUFFIX.get(path.suffix.lower())


def _load_cover_image_file(path: Path) -> Tuple[Optional[bytes], Optional[str], Optional[str]]:
    if not path.is_file():
        return None, None, tool_error(f"封面文件不存在: {path}", code=400)
    mime = _guess_cover_mime(path)
    if not mime:
        return None, None, tool_error("封面仅支持 JPG、PNG、WebP 或 GIF", code=400)
    try:
        size = path.stat().st_size
    except OSError as exc:
        return None, None, tool_error(f"无法读取封面: {exc}", code=400)
    if size == 0:
        return None, None, tool_error("封面图片不能为空", code=400)
    if size > _MAX_COVER_BYTES:
        return None, None, tool_error("封面图片不能超过 5MB", code=400)
    try:
        return path.read_bytes(), mime, None
    except OSError as exc:
        return None, None, tool_error(f"读取封面失败: {exc}", code=400)


def _discover_sibling_cover(source_file: Path) -> Optional[Path]:
    """Match desktop defaultProjectCoverPath: ``{stem}-cover.png`` (+ jpg/webp/gif)."""
    parent = source_file.parent
    stem = source_file.stem
    for suffix in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
        candidate = parent / f"{stem}-cover{suffix}"
        if candidate.is_file():
            return candidate
    return None


def _generate_default_cover_png(title: str) -> bytes:
    """Simple branded cover when no image/sibling cover exists (HTML etc.)."""
    from PIL import Image, ImageDraw, ImageFont

    width, height = 800, 600
    img = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(img)
    for y in range(height):
        t = y / max(1, height - 1)
        r = int(20 + (88 - 20) * t)
        g = int(8 + (36 - 8) * t)
        b = int(48 + (140 - 48) * t)
        draw.line([(0, y), (width, y)], fill=(r, g, b))

    margin = 64
    card = [margin, margin + 40, width - margin, height - margin]
    draw.rounded_rectangle(card, radius=28, fill=(42, 28, 72), outline=(210, 200, 255), width=2)

    text = (title or "作品").strip() or "作品"
    if len(text) > 40:
        text = text[:39] + "…"
    try:
        font = ImageFont.truetype("/System/Library/Fonts/PingFang.ttc", 42)
    except Exception:  # noqa: BLE001
        try:
            font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", 40)
        except Exception:  # noqa: BLE001
            font = ImageFont.load_default()

    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (width - tw) // 2
    y = (height - th) // 2
    draw.text((x, y), text, fill=(255, 255, 255), font=font)

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    data = buf.getvalue()
    if len(data) > _MAX_COVER_BYTES:
        buf = io.BytesIO()
        img.resize((640, 480)).save(buf, format="PNG", optimize=True)
        data = buf.getvalue()
    return data


def _download_public_cover_image(url: str) -> Tuple[Optional[bytes], Optional[str]]:
    """Download a public cover image URL. Returns (bytes, mime) or (None, None)."""
    if not url or not str(url).strip():
        return None, None
    cover_url = str(url).strip()
    try:
        req = urllib.request.Request(
            cover_url,
            headers={"Accept": "image/*", "User-Agent": "vibe-org-ops/1"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=_HTTP_TIMEOUT_SEC, context=urllib_ssl_context()) as resp:
            body = resp.read()
            ctype = ""
            try:
                ctype = resp.headers.get_content_type() or ""
            except Exception:  # noqa: BLE001
                ctype = str(resp.headers.get("Content-Type") or "")
    except Exception as exc:  # noqa: BLE001
        logger.debug("download cover failed: %s", exc)
        return None, None
    if not body:
        return None, None
    mime = ctype.split(";")[0].strip().lower() if ctype else ""
    if mime not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        lower = cover_url.lower().split("?", 1)[0]
        if lower.endswith(".jpg") or lower.endswith(".jpeg"):
            mime = "image/jpeg"
        elif lower.endswith(".webp"):
            mime = "image/webp"
        elif lower.endswith(".gif"):
            mime = "image/gif"
        else:
            mime = "image/png"
    return body, mime


def _fetch_series_cover_for_publish(series_id: int) -> Tuple[Optional[bytes], Optional[str], Optional[str]]:
    """Load org course-series coverImageUrl as publish cover. Returns (bytes, mime, source)."""
    raw = _backend_request("GET", f"/api/org/course-series/{series_id}")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return None, None, None
    if not parsed.get("success"):
        return None, None, None
    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    cover_url = data.get("coverImageUrl") or data.get("cover_image_url")
    body, mime = _download_public_cover_image(str(cover_url) if cover_url else "")
    if body is None or mime is None:
        return None, None, None
    return body, mime, f"series_cover:{series_id}"


def _resolve_publish_cover(
    *,
    cover_file_path: Any,
    source_file_path: Any,
    title: str,
    auto_cover: bool,
    series_id: Optional[int] = None,
) -> Tuple[Optional[bytes], Optional[str], Optional[str], Optional[str]]:
    """Return (bytes, mime, source_label, error_json). error only for explicit bad cover path."""
    if cover_file_path is not None and str(cover_file_path).strip():
        path = _resolve_local_path(cover_file_path)
        assert path is not None
        data, mime, err = _load_cover_image_file(path)
        if err:
            return None, None, None, err
        return data, mime, f"cover_file:{path}", None

    if series_id is not None:
        data, mime, source = _fetch_series_cover_for_publish(int(series_id))
        if data is not None and mime is not None:
            return data, mime, source or f"series_cover:{series_id}", None

    if not auto_cover:
        return None, None, None, None

    source = _resolve_local_path(source_file_path)
    if source is not None:
        sibling = _discover_sibling_cover(source)
        if sibling is not None:
            data, mime, err = _load_cover_image_file(sibling)
            if not err:
                return data, mime, f"sibling:{sibling}", None
        # Image project: use the artwork itself (desktop parity).
        if _guess_cover_mime(source) and source.is_file():
            data, mime, err = _load_cover_image_file(source)
            if not err:
                return data, mime, f"image_source:{source}", None

    # HTML / code / etc.: generate a title card so community feed is not blank.
    try:
        return _generate_default_cover_png(title), "image/png", "generated", None
    except Exception as exc:  # noqa: BLE001
        logger.debug("default cover generation failed: %s", exc)
        return None, None, None, None


def _upload_published_work_cover(work_id: int, data: bytes, content_type: str) -> str:
    return _backend_request_bytes(
        "PUT",
        f"/api/student/published-works/{work_id}/cover",
        data=data,
        content_type=content_type,
    )


def _parse_positive_id(value: Any, field: str = "id") -> Tuple[Optional[int], Optional[str]]:
    if value is None:
        return None, tool_error(f"缺少参数 {field}", code=400)
    text = str(value).strip()
    if not _ID_RE.fullmatch(text):
        return None, tool_error(f"无效的 {field}", code=400, value=value)
    return int(text), None


def _optional_int(value: Any, field: str) -> Tuple[Optional[int], Optional[str]]:
    if value is None or value == "":
        return None, None
    text = str(value).strip()
    if not re.fullmatch(r"-?[0-9]+", text):
        return None, tool_error(f"无效的 {field}", code=400, value=value)
    return int(text), None


def _require_nonempty_str(value: Any, field: str, *, max_len: int = 80) -> Tuple[Optional[str], Optional[str]]:
    if value is None:
        return None, tool_error(f"缺少参数 {field}", code=400)
    text = str(value).strip()
    if not text:
        return None, tool_error(f"{field} 不能为空", code=400)
    if len(text) > max_len:
        return None, tool_error(f"{field} 过长（最多 {max_len} 字符）", code=400)
    return text, None


def _validate_password_for_role(role: str, password: str) -> Optional[str]:
    """Mirror backend AccountPasswordRules; return tool_error JSON or None."""
    pw = password.strip()
    if role == "STUDENT":
        if not _STUDENT_PIN_RE.fullmatch(pw):
            return tool_error("学员密码须为 6 位数字", code=400)
        if pw in _WEAK_STUDENT_PINS:
            return tool_error("密码过于简单，请更换其他 6 位数字", code=400)
        return None
    if len(pw) < 8 or not _HAS_LETTER_RE.search(pw) or not _HAS_DIGIT_RE.search(pw):
        return tool_error("密码至少 8 位，且同时包含字母和数字", code=400)
    if pw.lower() in _WEAK_ACCOUNT_PASSWORDS:
        return tool_error("密码过于简单，请更换更复杂的密码", code=400)
    return None


def _optional_sync_remark(args: dict) -> Tuple[Optional[str], Optional[str]]:
    """Optional sync-version remark (max 80 chars, matches backend)."""
    raw = args.get("remark")
    if raw is None:
        return None, None
    text = str(raw).strip()
    if not text:
        return None, None
    if len(text) > _MAX_SYNC_REMARK_LEN:
        return None, tool_error(
            f"同步备注最多 {_MAX_SYNC_REMARK_LEN} 字",
            code=400,
        )
    return text, None


def _optional_iso_instant(value: Any, field: str) -> Tuple[Optional[str], Optional[str]]:
    if value is None or value == "":
        return None, None
    text = str(value).strip()
    # Accept ISO-8601-ish strings; backend parses Instant.
    if len(text) < 10 or len(text) > 40:
        return None, tool_error(f"无效的 {field}（请用 ISO-8601，如 2027-01-01T00:00:00Z）", code=400)
    return text, None


def _confirm_props(*, need_id: bool = True, need_name: bool = False) -> Dict[str, Any]:
    """Schema fragments for destructive-action confirmation."""
    props: Dict[str, Any] = {
        "confirm": {
            "type": "boolean",
            "description": "必须为 true，表示用户已明确确认执行破坏性操作",
        },
    }
    if need_id:
        props["confirm_id"] = {
            "type": "integer",
            "description": "必须与目标 ID 完全一致，防止误删其它对象",
        }
    if need_name:
        props["confirm_name"] = {
            "type": "string",
            "description": "必须与目标名称完全一致（先 list/get 再复述）",
        }
    return props


def _require_destructive_confirm(
    args: dict,
    *,
    action: str,
    target_id: Optional[int] = None,
    target_name: Optional[str] = None,
) -> Optional[str]:
    """Block destructive calls unless confirm=true and id/name match."""
    if args.get("confirm") is not True:
        return tool_error(
            f"{action}需要显式确认：设置 confirm=true，"
            "并提供与目标一致的 confirm_id / confirm_name。"
            "请先向用户确认具体对象后再调用。",
            code=400,
            needs_confirm=True,
        )

    if target_id is not None:
        confirm_id, bad = _optional_int(args.get("confirm_id"), "confirm_id")
        if bad:
            return bad
        if confirm_id is None:
            return tool_error(
                "缺少 confirm_id（须与目标 ID 一致）",
                code=400,
                needs_confirm=True,
            )
        if confirm_id != target_id:
            return tool_error(
                "confirm_id 与目标 ID 不一致，已拒绝执行",
                code=400,
                needs_confirm=True,
                expected_id=target_id,
            )

    if target_name is not None:
        provided = str(args.get("confirm_name") or "").strip()
        expected = target_name.strip()
        if not provided:
            return tool_error(
                "缺少 confirm_name（须与目标名称完全一致）",
                code=400,
                needs_confirm=True,
            )
        if provided != expected:
            return tool_error(
                "confirm_name 与目标名称不一致，已拒绝执行",
                code=400,
                needs_confirm=True,
            )
    return None


def _require_user_approval(action: str, summary: str, pattern_key: str) -> Optional[str]:
    """Desktop/gateway human approval for destructive org mutations.

    Outside gateway contexts (unit tests / headless), auto-allow so confirm
    gates remain the primary automated protection. Fail closed when the
    gateway surface is active but the user denies.
    """
    try:
        from tools.approval import _is_gateway_approval_context, request_user_approval
    except Exception:  # noqa: BLE001
        return None

    if not _is_gateway_approval_context():
        return None

    choice = request_user_approval(
        summary,
        action,
        pattern_key=pattern_key,
        allow_permanent=False,
        surface="org-ops",
    )
    if choice in ("once", "session", "always"):
        return None
    return tool_error(
        f"用户拒绝了操作：{action}",
        code=403,
        approved=False,
        choice=choice,
    )


def _gate_destructive(
    args: dict,
    *,
    action: str,
    summary: str,
    pattern_key: str,
    target_id: Optional[int] = None,
    target_name: Optional[str] = None,
) -> Optional[str]:
    """Model-side confirm gate, then desktop/gateway human approval."""
    gate = _require_destructive_confirm(
        args, action=action, target_id=target_id, target_name=target_name
    )
    if gate:
        return gate
    return _require_user_approval(action, summary, pattern_key)


# ---------------------------------------------------------------------------
# Handlers — member (STUDENT+)
# ---------------------------------------------------------------------------


def _handle_me_usage_overview(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    days, bad = _optional_int(args.get("days"), "days")
    if bad:
        return bad
    query = {"days": days} if days is not None else None
    return _backend_request("GET", "/api/org/billing/me/usage-overview", query=query)


def _handle_me_usage_records(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    query: Dict[str, Any] = {}
    for key in ("days", "page", "pageSize"):
        value, bad = _optional_int(args.get(key), key)
        if bad:
            return bad
        if value is not None:
            query[key] = value
    return _backend_request("GET", "/api/org/billing/me/usage-records", query=query or None)


def _handle_list_published_works(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    sort = str(args.get("sort") or "latest").strip().lower()
    query = None
    if sort == "hot":
        query = {"sort": "HOT"}
    elif sort not in ("", "latest"):
        return tool_error("sort 仅支持 latest 或 hot", code=400)
    return _backend_request("GET", "/api/org/published-works", query=query)


def _handle_get_published_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/org/published-works/{work_id}")


def _handle_toggle_work_like(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    return _backend_request("POST", f"/api/org/published-works/{work_id}/like")


def _handle_toggle_work_favorite(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    return _backend_request("POST", f"/api/org/published-works/{work_id}/favorite")


def _handle_list_my_published_works(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/student/published-works")


def _assert_own_published_work(work_id: int) -> Optional[str]:
    """Refuse mutations on other authors' works (defense in depth; backend also 403s).

    Verifies ``work_id`` appears in the current user's published-works list.
    Teachers/admins must use ``org_moderate_unpublish_work`` for moderation
    unpublish — not the ``*_my_work*`` tools.
    """
    listed = _backend_request("GET", "/api/student/published-works")
    try:
        parsed = json.loads(listed)
    except json.JSONDecodeError:
        return tool_error("无法校验作品归属", code=502)
    if not parsed.get("success"):
        return listed
    items = parsed.get("data")
    if not isinstance(items, list):
        return tool_error("无法校验作品归属", code=502)
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            if int(item.get("id")) == work_id:
                return None
        except (TypeError, ValueError):
            continue

    # Optional richer message when runtime userId + org detail are available.
    org = _load_org_runtime()
    my_uid = org.get("userId")
    detail = _backend_request("GET", f"/api/org/published-works/{work_id}")
    try:
        detail_parsed = json.loads(detail)
    except json.JSONDecodeError:
        detail_parsed = {}
    author = None
    if detail_parsed.get("success") and isinstance(detail_parsed.get("data"), dict):
        data = detail_parsed["data"]
        author = data.get("authorDisplayName") or data.get("authorLogin")
        owner_id = data.get("userId")
        if my_uid is not None and owner_id is not None:
            try:
                if int(owner_id) == int(my_uid):
                    # Own work but missing from student list (e.g. race) — allow.
                    return None
            except (TypeError, ValueError):
                pass

    msg = "只能修改自己的作品，不能修改其他作者的作品"
    if author:
        msg = f"{msg}（该作品作者：{author}）"
    return tool_error(msg, code=403, work_id=work_id)


def _handle_update_my_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    owned = _assert_own_published_work(work_id)
    if owned:
        return owned
    body: Dict[str, Any] = {}
    if args.get("title") is not None:
        body["title"] = str(args.get("title"))
    if args.get("description") is not None:
        body["description"] = str(args.get("description"))
    if not body:
        return tool_error("请至少提供 title 或 description", code=400)
    return _backend_request("PUT", f"/api/student/published-works/{work_id}", body=body)


def _handle_republish_my_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    owned = _assert_own_published_work(work_id)
    if owned:
        return owned
    return _backend_request("POST", f"/api/student/published-works/{work_id}/republish")


def _handle_unpublish_my_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    gate = _gate_destructive(
        args,
        action="下架作品",
        summary=f"org_unpublish_my_work(work_id={work_id})",
        pattern_key="org_ops:unpublish_my_work",
        target_id=work_id,
    )
    if gate:
        return gate
    owned = _assert_own_published_work(work_id)
    if owned:
        return owned
    return _backend_request("DELETE", f"/api/student/published-works/{work_id}")


def _handle_get_cloud_storage(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/student/cloud-storage")


def _handle_list_cloud_projects(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    query: Dict[str, Any] = {}
    for key, arg_key in (
        ("page", "page"),
        ("pageSize", "page_size"),
        ("projectType", "project_type"),
        ("keyword", "keyword"),
        ("uploadStatus", "upload_status"),
    ):
        raw = args.get(arg_key)
        if raw is None or raw == "":
            continue
        if key in ("page", "pageSize"):
            parsed, bad = _optional_int(raw, arg_key)
            if bad:
                return bad
            if parsed is not None:
                query[key] = parsed
        else:
            query[key] = str(raw).strip()
    return _backend_request("GET", "/api/student/projects", query=query or None)


def _handle_get_cloud_project(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/student/projects/{project_id}")


def _handle_list_cloud_project_files(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    query: Dict[str, Any] = {}
    revision = args.get("revision")
    if revision is not None and str(revision).strip() != "":
        rev, bad = _parse_positive_id(revision, "revision")
        if bad:
            return bad
        query["revision"] = rev
    return _backend_request(
        "GET",
        f"/api/student/projects/{project_id}/site-files",
        query=query or None,
    )


def _handle_list_cloud_sync_versions(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/student/projects/{project_id}/sync-versions")


def _handle_delete_cloud_sync_version(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    revision, bad = _parse_positive_id(args.get("revision"), "revision")
    if bad:
        return bad
    confirm_err = _require_destructive_confirm(
        args,
        action="删除云端同步版本",
        target_id=revision,
    )
    if confirm_err:
        return confirm_err
    return _backend_request(
        "DELETE",
        f"/api/student/projects/{project_id}/sync-versions/{revision}",
    )


def _handle_create_cloud_project(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    relative_path, bad = _normalize_relative_path(args.get("relative_path"))
    if bad:
        return bad
    project_type, bad = _parse_cloud_project_type(args.get("project_type"))
    if bad:
        return bad
    title = str(args.get("title") or "").strip()
    if not title:
        title = relative_path.rsplit("/", 1)[-1]
    byte_size = args.get("byte_size")
    if byte_size is None:
        byte_size = 0
    else:
        parsed, bad = _optional_int(byte_size, "byte_size")
        if bad:
            return bad
        byte_size = max(0, parsed or 0)
    body: Dict[str, Any] = {
        "title": title,
        "relativePath": relative_path,
        "projectType": project_type,
        "byteSize": byte_size,
    }
    mime = args.get("mime_type")
    if mime is not None and str(mime).strip():
        body["mimeType"] = str(mime).strip()
    return _backend_request("POST", "/api/student/projects", body=body)


def _handle_upload_cloud_project_content(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    data, bad = _decode_upload_payload(args)
    if bad:
        return bad
    assert data is not None
    mime = str(args.get("mime_type") or "text/html; charset=utf-8").strip()
    remark, bad = _optional_sync_remark(args)
    if bad:
        return bad
    query = {"remark": remark} if remark else None
    return _backend_request_bytes(
        "PUT",
        f"/api/student/projects/{project_id}/content",
        query=query,
        data=data,
        content_type=mime,
    )


def _handle_upload_cloud_site_file(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    relative_path, bad = _normalize_relative_path(args.get("relative_path"))
    if bad:
        return bad
    data, bad = _decode_upload_payload(args)
    if bad:
        return bad
    assert data is not None
    mime = str(args.get("mime_type") or "application/octet-stream").strip()
    return _backend_request_bytes(
        "PUT",
        f"/api/student/projects/{project_id}/site-files/content",
        query={"relativePath": relative_path},
        data=data,
        content_type=mime,
    )


def _handle_complete_cloud_site_upload(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    body: Dict[str, Any] = {}
    entry = args.get("entry_relative_path")
    if entry is not None and str(entry).strip():
        normalized, bad = _normalize_relative_path(entry, "entry_relative_path")
        if bad:
            return bad
        body["entryRelativePath"] = normalized
    remark, bad = _optional_sync_remark(args)
    if bad:
        return bad
    if remark:
        body["remark"] = remark
    return _backend_request(
        "POST",
        f"/api/student/projects/{project_id}/site-files/complete",
        body=body,
    )


def _handle_publish_cloud_project(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    project_id, bad = _parse_positive_id(args.get("project_id"), "project_id")
    if bad:
        return bad
    body: Dict[str, Any] = {}
    title = ""
    if args.get("title") is not None:
        title = str(args.get("title")).strip()
        body["title"] = title
    if args.get("description") is not None:
        body["description"] = str(args.get("description")).strip()
    scope = args.get("scope")
    if scope is not None and str(scope).strip():
        scope_u = str(scope).strip().upper()
        if scope_u not in _VALID_PUBLISH_SCOPES:
            return tool_error(
                "scope 无效",
                code=400,
                allowed=sorted(_VALID_PUBLISH_SCOPES),
            )
        body["scope"] = scope_u
    else:
        body["scope"] = "ORG"

    auto_cover = args.get("auto_cover")
    if auto_cover is None:
        auto_cover = True
    else:
        auto_cover = bool(auto_cover)

    publish_series_id = None
    if args.get("series_id") is not None and str(args.get("series_id")).strip() != "":
        publish_series_id, series_bad = _parse_positive_id(args.get("series_id"), "series_id")
        if series_bad:
            return series_bad

    cover_bytes, cover_mime, cover_source, cover_err = _resolve_publish_cover(
        cover_file_path=args.get("cover_file_path"),
        source_file_path=args.get("source_file_path") or args.get("file_path"),
        title=title or str(args.get("title") or "作品"),
        auto_cover=auto_cover,
        series_id=publish_series_id,
    )
    if cover_err:
        return cover_err

    published = _backend_request(
        "POST",
        f"/api/student/projects/{project_id}/publish",
        body=body,
    )
    try:
        parsed = json.loads(published)
    except json.JSONDecodeError:
        return published
    if not parsed.get("success"):
        return published

    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    work_id = data.get("id")
    # Skip upload when backend already set a cover (e.g. IMAGE_SINGLE auto-cover)
    # unless caller supplied an explicit cover_file_path / we resolved a local image.
    existing_cover = data.get("coverUrl")
    should_upload = cover_bytes is not None and cover_mime is not None
    if should_upload and existing_cover and cover_source == "generated":
        should_upload = False
    if should_upload and work_id:
        cover_result = _upload_published_work_cover(int(work_id), cover_bytes, cover_mime)
        try:
            cover_parsed = json.loads(cover_result)
        except json.JSONDecodeError:
            cover_parsed = {"success": False, "error": cover_result}
        if cover_parsed.get("success") and isinstance(cover_parsed.get("data"), dict):
            parsed["data"] = cover_parsed["data"]
            parsed["coverSource"] = cover_source
        else:
            parsed["coverWarning"] = cover_parsed.get("error") or "封面上传失败"
            parsed["coverSource"] = cover_source
    elif cover_source:
        parsed["coverSource"] = cover_source
    return json.dumps(parsed, ensure_ascii=False)


def _handle_upload_my_work_cover(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    owned = _assert_own_published_work(work_id)
    if owned:
        return owned
    cover_path = args.get("cover_file_path") or args.get("file_path")
    if cover_path is None or str(cover_path).strip() == "":
        return tool_error("请提供 cover_file_path", code=400)
    path = _resolve_local_path(cover_path)
    assert path is not None
    data, mime, load_err = _load_cover_image_file(path)
    if load_err:
        return load_err
    assert data is not None and mime is not None
    return _upload_published_work_cover(work_id, data, mime)


def _handle_active_lesson_prompts(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/org/me/active-lesson-prompts")


def _handle_active_lesson_outcomes(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/org/me/active-lesson-outcomes")


def _handle_list_knowledge_bases(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/org/knowledge-bases")


def _handle_search_knowledge_base(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    question = str(args.get("question") or "").strip()
    if not question:
        return tool_error("question 不能为空", code=400)
    body: Dict[str, Any] = {"question": question}
    kb_codes = args.get("kb_codes")
    if isinstance(kb_codes, list):
        cleaned = [str(item).strip() for item in kb_codes if str(item).strip()]
        if cleaned:
            body["kbCodes"] = cleaned
    top_k = args.get("top_k")
    if top_k is not None:
        try:
            body["topK"] = int(top_k)
        except (TypeError, ValueError):
            return tool_error("top_k 必须是整数", code=400)
    return _backend_request("POST", "/api/org/knowledge-bases/search", body=body)


def _handle_list_work_files(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/public/works/{work_id}/files")


def _handle_get_work_file_source(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    relative = str(args.get("relative_path") or "").strip().replace("\\", "/")
    while relative.startswith("/"):
        relative = relative[1:]
    if not relative or ".." in relative.split("/") or not _RELATIVE_FILE_RE.fullmatch(relative):
        return tool_error("无效的 relative_path", code=400)
    encoded = _encode_file_path(relative)
    return _backend_request(
        "GET",
        f"/api/public/works/{work_id}/files/{encoded}",
        text_response=True,
    )


# ---------------------------------------------------------------------------
# Handlers — teacher+
# ---------------------------------------------------------------------------


def _handle_list_course_series(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/course-series")


def _handle_get_course_series(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/org/course-series/{series_id}")


def _handle_course_distill_settings(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/course-library/distill-settings")


def _handle_import_distilled_course(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    title, bad = _require_nonempty_str(args.get("title"), "title", max_len=128)
    if bad:
        return bad
    lesson_title, bad = _require_nonempty_str(args.get("lesson_title"), "lesson_title", max_len=200)
    if bad:
        return bad
    lesson_plan, bad = _require_nonempty_str(
        args.get("lesson_plan_markdown"), "lesson_plan_markdown", max_len=500_000
    )
    if bad:
        return bad

    series_id = None
    if args.get("series_id") is not None and str(args.get("series_id")).strip() != "":
        series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
        if bad:
            return bad

    body: Dict[str, Any] = {
        "title": title,
        "lessonTitle": lesson_title,
        "lessonPlanMarkdown": lesson_plan,
    }
    description = str(args.get("description") or "").strip()
    if description:
        body["description"] = description[:1000]
    lesson_summary = str(args.get("lesson_summary") or "").strip()
    if lesson_summary:
        body["lessonSummary"] = lesson_summary[:1000]
    if args.get("suggested_minutes") is not None:
        try:
            body["suggestedMinutes"] = max(1, int(args.get("suggested_minutes")))
        except (TypeError, ValueError):
            return tool_error("suggested_minutes 须为正整数", code=400)
    if args.get("estimated_credits") is not None:
        try:
            body["estimatedCredits"] = max(0, int(args.get("estimated_credits")))
        except (TypeError, ValueError):
            return tool_error("estimated_credits 须为非负整数", code=400)

    slides_err = _append_slides_payload(args, body)
    if slides_err:
        return slides_err

    if series_id is not None:
        lesson_id, lesson_bad = _optional_positive_id(args.get("lesson_id"), "lesson_id")
        if lesson_bad:
            return lesson_bad
        if lesson_id is not None:
            body["lessonId"] = lesson_id
        return _backend_request(
            "PUT",
            f"/api/org/course-library/{series_id}/distill-content",
            body=body,
            timeout_sec=_HTTP_UPLOAD_TIMEOUT_SEC,
        )

    return _backend_request(
        "POST",
        "/api/org/course-library/distill-import",
        body=body,
        timeout_sec=_HTTP_UPLOAD_TIMEOUT_SEC,
    )


def _append_slides_payload(args: dict, body: Dict[str, Any]) -> Optional[str]:
    """Fill slidesHtmlZipBase64 / slidesPptxBase64 on body. Return error JSON or None."""
    html_b64 = str(args.get("slides_html_zip_base64") or "").strip()
    html_path = str(args.get("slides_html_zip_path") or "").strip()
    if html_path:
        path = Path(html_path).expanduser()
        if not path.is_file():
            return tool_error(f"HTML 课件 zip 不存在: {html_path}", code=400)
        if path.suffix.lower() != ".zip":
            return tool_error("slides_html_zip_path 须为 .zip 文件", code=400)
        try:
            raw = path.read_bytes()
        except OSError as exc:
            return tool_error(f"读取课件 zip 失败: {exc}", code=400)
        max_zip = 80 * 1024 * 1024
        if len(raw) > max_zip:
            return tool_error("HTML 课件 zip 过大（上限 80MB）", code=400)
        if len(raw) == 0:
            return tool_error("HTML 课件 zip 为空", code=400)
        html_b64 = base64.b64encode(raw).decode("ascii")
        if not str(args.get("slides_html_file_name") or "").strip():
            body["slidesHtmlFileName"] = path.name[:128]

    if html_b64:
        if "," in html_b64 and html_b64.lower().startswith("data:"):
            html_b64 = html_b64.split(",", 1)[1].strip()
        body["slidesHtmlZipBase64"] = html_b64
        html_name = str(
            args.get("slides_html_file_name") or body.get("slidesHtmlFileName") or "课件.zip"
        ).strip()
        body["slidesHtmlFileName"] = (html_name or "课件.zip")[:128]

    slides_b64 = str(args.get("slides_pptx_base64") or "").strip()
    if slides_b64:
        if "," in slides_b64 and slides_b64.lower().startswith("data:"):
            slides_b64 = slides_b64.split(",", 1)[1].strip()
        body["slidesPptxBase64"] = slides_b64
        slides_name = str(args.get("slides_file_name") or "课件.pptx").strip() or "课件.pptx"
        body["slidesFileName"] = slides_name[:128]

    if not body.get("slidesHtmlZipBase64") and not body.get("slidesPptxBase64"):
        return tool_error(
            "请提供 HTML 课件 zip：slides_html_zip_path 或 slides_html_zip_base64",
            code=400,
        )
    return None


def _optional_positive_id(raw: Any, field: str) -> Tuple[Optional[int], Optional[str]]:
    """Parse optional positive id. Empty/None → (None, None); invalid → (None, error_json)."""
    if raw is None or str(raw).strip() == "":
        return None, None
    return _parse_positive_id(raw, field)


def _next_lesson_sort_order(series_id: int) -> int:
    """Best-effort next sortOrder from course-series detail; default 1."""
    raw = _backend_request("GET", f"/api/org/course-series/{series_id}")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return 1
    if not parsed.get("success"):
        return 1
    data = parsed.get("data") if isinstance(parsed.get("data"), dict) else {}
    lessons = data.get("lessons") if isinstance(data.get("lessons"), list) else []
    max_sort = 0
    for item in lessons:
        if not isinstance(item, dict):
            continue
        try:
            sort_order = int(item.get("sortOrder") or 0)
        except (TypeError, ValueError):
            continue
        if sort_order > max_sort:
            max_sort = sort_order
    return max_sort + 1 if max_sort > 0 else len(lessons) + 1


def _handle_update_course_series(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad

    body: Dict[str, Any] = {}
    if args.get("title") is not None and str(args.get("title")).strip() != "":
        title, bad = _require_nonempty_str(args.get("title"), "title", max_len=128)
        if bad:
            return bad
        body["title"] = title
    if "description" in args:
        desc = args.get("description")
        if desc is None:
            body["description"] = None
        else:
            body["description"] = str(desc).strip()[:1000]
    if args.get("version") is not None and str(args.get("version")).strip() != "":
        version, bad = _require_nonempty_str(args.get("version"), "version", max_len=32)
        if bad:
            return bad
        body["version"] = version
    if args.get("status") is not None and str(args.get("status")).strip() != "":
        status = str(args.get("status")).strip().upper()
        if status not in ("DRAFT", "PUBLISHED", "ARCHIVED"):
            return tool_error("status 仅支持 DRAFT / PUBLISHED / ARCHIVED", code=400)
        body["status"] = status

    if not body:
        return tool_error("请至少提供 title、description、version 或 status 之一", code=400)

    return _backend_request("PUT", f"/api/org/course-library/{series_id}", body=body)


def _handle_create_course_lesson(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad
    title, bad = _require_nonempty_str(args.get("title"), "title", max_len=128)
    if bad:
        return bad

    sort_order = None
    if args.get("sort_order") is not None and str(args.get("sort_order")).strip() != "":
        try:
            sort_order = max(1, int(args.get("sort_order")))
        except (TypeError, ValueError):
            return tool_error("sort_order 须为正整数", code=400)
    else:
        sort_order = _next_lesson_sort_order(series_id)

    suggested_minutes = 90
    if args.get("suggested_minutes") is not None and str(args.get("suggested_minutes")).strip() != "":
        try:
            suggested_minutes = max(1, int(args.get("suggested_minutes")))
        except (TypeError, ValueError):
            return tool_error("suggested_minutes 须为正整数", code=400)

    body: Dict[str, Any] = {
        "title": title,
        "sortOrder": sort_order,
        "suggestedMinutes": suggested_minutes,
        "status": "DRAFT",
    }
    if "summary" in args and args.get("summary") is not None:
        body["summary"] = str(args.get("summary")).strip()[:1000]
    if args.get("estimated_credits") is not None and str(args.get("estimated_credits")).strip() != "":
        try:
            body["estimatedCredits"] = max(1, int(args.get("estimated_credits")))
        except (TypeError, ValueError):
            return tool_error("estimated_credits 须为正整数", code=400)
    if args.get("status") is not None and str(args.get("status")).strip() != "":
        status = str(args.get("status")).strip().upper()
        if status not in ("DRAFT", "PUBLISHED", "ARCHIVED"):
            return tool_error("status 仅支持 DRAFT / PUBLISHED / ARCHIVED", code=400)
        body["status"] = status

    return _backend_request(
        "POST",
        f"/api/org/course-library/{series_id}/lessons",
        body=body,
    )


def _handle_update_course_lesson(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    lesson_id, bad = _parse_positive_id(args.get("lesson_id"), "lesson_id")
    if bad:
        return bad
    title, bad = _require_nonempty_str(args.get("title"), "title", max_len=128)
    if bad:
        return bad
    try:
        sort_order = max(1, int(args.get("sort_order")))
    except (TypeError, ValueError):
        return tool_error("sort_order 须为正整数", code=400)
    try:
        suggested_minutes = max(1, int(args.get("suggested_minutes")))
    except (TypeError, ValueError):
        return tool_error("suggested_minutes 须为正整数", code=400)

    body: Dict[str, Any] = {
        "title": title,
        "sortOrder": sort_order,
        "suggestedMinutes": suggested_minutes,
    }
    if "summary" in args and args.get("summary") is not None:
        body["summary"] = str(args.get("summary")).strip()[:1000]
    if args.get("estimated_credits") is not None and str(args.get("estimated_credits")).strip() != "":
        try:
            body["estimatedCredits"] = max(1, int(args.get("estimated_credits")))
        except (TypeError, ValueError):
            return tool_error("estimated_credits 须为正整数", code=400)
    if args.get("status") is not None and str(args.get("status")).strip() != "":
        status = str(args.get("status")).strip().upper()
        if status not in ("DRAFT", "PUBLISHED", "ARCHIVED"):
            return tool_error("status 仅支持 DRAFT / PUBLISHED / ARCHIVED", code=400)
        body["status"] = status

    return _backend_request(
        "PUT",
        f"/api/org/course-library/lessons/{lesson_id}",
        body=body,
    )


def _handle_delete_course_lesson(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    lesson_id, bad = _parse_positive_id(args.get("lesson_id"), "lesson_id")
    if bad:
        return bad
    confirm_err = _require_destructive_confirm(
        args, action="删除课时", target_id=lesson_id
    )
    if confirm_err:
        return confirm_err
    return _backend_request("DELETE", f"/api/org/course-library/lessons/{lesson_id}")


def _handle_update_course_lesson_plan(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad
    lesson_plan, bad = _require_nonempty_str(
        args.get("lesson_plan_markdown"), "lesson_plan_markdown", max_len=500_000
    )
    if bad:
        return bad

    body: Dict[str, Any] = {"lessonPlanMarkdown": lesson_plan}
    lesson_id, lesson_bad = _optional_positive_id(args.get("lesson_id"), "lesson_id")
    if lesson_bad:
        return lesson_bad
    if lesson_id is not None:
        body["lessonId"] = lesson_id
    if args.get("lesson_title") is not None and str(args.get("lesson_title")).strip() != "":
        lesson_title, bad = _require_nonempty_str(args.get("lesson_title"), "lesson_title", max_len=200)
        if bad:
            return bad
        body["lessonTitle"] = lesson_title
    if "lesson_summary" in args and args.get("lesson_summary") is not None:
        body["lessonSummary"] = str(args.get("lesson_summary")).strip()[:1000]

    return _backend_request(
        "PUT",
        f"/api/org/course-library/{series_id}/lesson-plan",
        body=body,
        timeout_sec=_HTTP_UPLOAD_TIMEOUT_SEC,
    )


def _handle_update_course_slides(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad

    body: Dict[str, Any] = {}
    lesson_id, lesson_bad = _optional_positive_id(args.get("lesson_id"), "lesson_id")
    if lesson_bad:
        return lesson_bad
    if lesson_id is not None:
        body["lessonId"] = lesson_id
    slides_err = _append_slides_payload(args, body)
    if slides_err:
        return slides_err

    return _backend_request(
        "PUT",
        f"/api/org/course-library/{series_id}/slides",
        body=body,
        timeout_sec=_HTTP_UPLOAD_TIMEOUT_SEC,
    )


def _handle_update_course_outcomes(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad

    raw_outcomes = args.get("outcomes")
    if not isinstance(raw_outcomes, list) or not raw_outcomes:
        return tool_error("请提供 outcomes（至少一件已发布到社区的作品）", code=400)

    outcomes = []
    for idx, item in enumerate(raw_outcomes):
        if not isinstance(item, dict):
            return tool_error(f"outcomes[{idx}] 需为对象", code=400)
        work_id, bad_work = _parse_positive_id(
            item.get("published_work_id"), f"outcomes[{idx}].published_work_id"
        )
        if bad_work:
            return bad_work
        entry: Dict[str, Any] = {"publishedWorkId": work_id}
        if item.get("title"):
            entry["title"] = str(item["title"]).strip()[:128]
        if item.get("description"):
            entry["description"] = str(item["description"]).strip()[:512]
        outcomes.append(entry)

    body: Dict[str, Any] = {"outcomes": outcomes}
    lesson_id, lesson_bad = _optional_positive_id(args.get("lesson_id"), "lesson_id")
    if lesson_bad:
        return lesson_bad
    if lesson_id is not None:
        body["lessonId"] = lesson_id
    if args.get("title"):
        body["title"] = str(args["title"]).strip()[:128]

    return _backend_request(
        "PUT",
        f"/api/org/course-library/{series_id}/outcomes",
        body=body,
    )


def _handle_upload_course_series_cover(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad
    cover_path = args.get("cover_file_path") or args.get("file_path")
    if cover_path is None or str(cover_path).strip() == "":
        return tool_error("请提供 cover_file_path", code=400)
    path = _resolve_local_path(cover_path)
    if path is None:
        return tool_error("无效的封面路径", code=400)
    data, mime, load_err = _load_cover_image_file(path)
    if load_err:
        return load_err
    return _backend_request_bytes(
        "PUT",
        f"/api/org/course-library/{series_id}/cover",
        data=data,
        content_type=mime,
    )


def _handle_clear_course_series_cover(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    series_id, bad = _parse_positive_id(args.get("series_id"), "series_id")
    if bad:
        return bad
    return _backend_request("DELETE", f"/api/org/course-library/{series_id}/cover")


def _handle_list_classes(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/classes")


def _handle_get_class(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/org/classes/{class_id}")


def _build_classroom_body(args: dict) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    name, bad = _require_nonempty_str(args.get("name"), "name", max_len=80)
    if bad:
        return None, bad

    usage_mode = str(args.get("usage_mode") or "CLASS_ONLY").strip().upper()
    if usage_mode not in ("CLASS_ONLY", "ALWAYS"):
        return None, tool_error("usage_mode 仅支持 CLASS_ONLY 或 ALWAYS", code=400)

    body: Dict[str, Any] = {
        "name": name,
        "usageMode": usage_mode,
    }
    raw_teacher = args.get("teacher_user_id")
    if raw_teacher is not None and raw_teacher != "":
        teacher_user_id, bad = _parse_positive_id(raw_teacher, "teacher_user_id")
        if bad:
            return None, bad
        body["teacherUserId"] = teacher_user_id

    if "series_id" in args:
        raw_series = args.get("series_id")
        if raw_series is None or raw_series == "":
            body["seriesId"] = None
        else:
            series_id, bad = _parse_positive_id(raw_series, "series_id")
            if bad:
                return None, bad
            body["seriesId"] = series_id
    return body, None


def _handle_create_class(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    body, bad = _build_classroom_body(args)
    if bad:
        return bad
    assert body is not None
    return _backend_request("POST", "/api/org/classes", body=body)


def _handle_update_class(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    body, bad = _build_classroom_body(args)
    if bad:
        return bad
    assert body is not None
    return _backend_request("PUT", f"/api/org/classes/{class_id}", body=body)


def _handle_archive_class(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    gate = _require_destructive_confirm(args, action="归档班级", target_id=class_id)
    if gate:
        return gate
    confirm_name = str(args.get("confirm_name") or "").strip()
    if not confirm_name:
        return tool_error(
            "归档班级还需要 confirm_name（须与班级实际名称完全一致）",
            code=400,
            needs_confirm=True,
        )
    detail_raw = _backend_request("GET", f"/api/org/classes/{class_id}")
    try:
        detail = json.loads(detail_raw)
    except json.JSONDecodeError:
        return detail_raw
    if not detail.get("success"):
        return detail_raw
    data = detail.get("data") if isinstance(detail.get("data"), dict) else {}
    actual_name = str(data.get("name") or "").strip()
    if not actual_name or confirm_name != actual_name:
        return tool_error(
            "confirm_name 与班级实际名称不一致，已拒绝归档",
            code=400,
            needs_confirm=True,
            expected_name=actual_name or None,
        )
    denied = _require_user_approval(
        "归档班级",
        f"org_archive_class(class_id={class_id}, name={actual_name})",
        "org_ops:archive_class",
    )
    if denied:
        return denied
    return _backend_request("DELETE", f"/api/org/classes/{class_id}")


def _handle_start_class_session(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    body: Dict[str, Any] = {}
    if args.get("lesson_id") is not None:
        lesson_id, bad = _parse_positive_id(args.get("lesson_id"), "lesson_id")
        if bad:
            return bad
        body["lessonId"] = lesson_id
    if args.get("session_credit_cap") is not None:
        cap, bad = _optional_int(args.get("session_credit_cap"), "session_credit_cap")
        if bad:
            return bad
        body["sessionCreditCap"] = cap
    for flag, key in (
        ("allow_image", "allowImage"),
        ("allow_music", "allowMusic"),
        ("allow_video", "allowVideo"),
        ("allow_podcast", "allowPodcast"),
    ):
        if flag in args and args.get(flag) is not None:
            body[key] = bool(args.get(flag))
    return _backend_request(
        "POST",
        f"/api/org/classes/{class_id}/sessions/start",
        body=body,
    )


def _handle_end_class_session(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    session_id, bad = _parse_positive_id(args.get("session_id"), "session_id")
    if bad:
        return bad
    return _backend_request(
        "POST",
        f"/api/org/classes/{class_id}/sessions/{session_id}/end",
        body={},
    )


def _handle_moderate_unpublish_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id"), "work_id")
    if bad:
        return bad
    gate = _gate_destructive(
        args,
        action="下架社区作品",
        summary=f"org_moderate_unpublish_work(work_id={work_id})",
        pattern_key="org_ops:moderate_unpublish_work",
        target_id=work_id,
    )
    if gate:
        return gate
    return _backend_request("POST", f"/api/org/published-works/{work_id}/unpublish")


# ---------------------------------------------------------------------------
# Handlers — admin+
# ---------------------------------------------------------------------------


def _handle_list_users(args: dict, **_kwargs) -> str:
    # Backend also gates by ORG_ACCOUNTS permission for teachers; surface 403 cleanly.
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/users")


def _handle_create_user(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err

    login, bad = _require_nonempty_str(args.get("login"), "login", max_len=64)
    if bad:
        return bad
    display_name, bad = _require_nonempty_str(args.get("display_name"), "display_name", max_len=64)
    if bad:
        return bad
    password, bad = _require_nonempty_str(args.get("password"), "password", max_len=64)
    if bad:
        return bad

    role = str(args.get("role") or "STUDENT").strip().upper()
    if role not in ("STUDENT", "TEACHER"):
        return tool_error("role 仅支持 STUDENT 或 TEACHER", code=400)

    pw_err = _validate_password_for_role(role, password)
    if pw_err:
        return pw_err

    body: Dict[str, Any] = {
        "login": login,
        "displayName": display_name,
        "password": password.strip(),
        "role": role,
    }

    package_id, bad = _optional_int(args.get("billing_package_id"), "billing_package_id")
    if bad:
        return bad
    if package_id is not None:
        if package_id <= 0:
            return tool_error("无效的 billing_package_id", code=400)
        body["billingPackageId"] = package_id

    expires_at, bad = _optional_iso_instant(args.get("expires_at"), "expires_at")
    if bad:
        return bad
    if expires_at is not None:
        body["expiresAt"] = expires_at

    if role == "TEACHER" and args.get("phone") is not None and str(args.get("phone")).strip():
        phone, bad = _require_nonempty_str(args.get("phone"), "phone", max_len=20)
        if bad:
            return bad
        body["phone"] = phone

    return _backend_request("POST", "/api/org/users", body=body)


def _handle_batch_import_students(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err

    raw_items = args.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        return tool_error("items 不能为空", code=400)
    if len(raw_items) > _MAX_BATCH_IMPORT:
        return tool_error(f"单次最多导入 {_MAX_BATCH_IMPORT} 个学员账号", code=400)

    default_password = None
    if args.get("default_password") is not None and str(args.get("default_password")).strip():
        default_password = str(args.get("default_password")).strip()
        pw_err = _validate_password_for_role("STUDENT", default_password)
        if pw_err:
            return pw_err

    default_package_id, bad = _optional_int(args.get("default_billing_package_id"), "default_billing_package_id")
    if bad:
        return bad
    default_expires, bad = _optional_iso_instant(args.get("default_expires_at"), "default_expires_at")
    if bad:
        return bad

    items: List[Dict[str, Any]] = []
    for index, raw in enumerate(raw_items, start=1):
        if not isinstance(raw, dict):
            return tool_error(f"items[{index}] 必须是对象", code=400)
        login, bad = _require_nonempty_str(raw.get("login"), f"items[{index}].login", max_len=64)
        if bad:
            return bad
        display_name, bad = _require_nonempty_str(
            raw.get("display_name") or raw.get("displayName"),
            f"items[{index}].display_name",
            max_len=64,
        )
        if bad:
            return bad
        item: Dict[str, Any] = {
            "row": int(raw.get("row") or index),
            "login": login,
            "displayName": display_name,
        }
        item_password = raw.get("password")
        if item_password is not None and str(item_password).strip():
            pw = str(item_password).strip()
            pw_err = _validate_password_for_role("STUDENT", pw)
            if pw_err:
                return pw_err
            item["password"] = pw
        elif default_password is None:
            return tool_error(
                f"items[{index}] 缺少 password，且未提供 default_password",
                code=400,
            )
        package_id, bad = _optional_int(
            raw.get("billing_package_id") if "billing_package_id" in raw else raw.get("billingPackageId"),
            f"items[{index}].billing_package_id",
        )
        if bad:
            return bad
        if package_id is not None:
            item["billingPackageId"] = package_id
        expires_at, bad = _optional_iso_instant(
            raw.get("expires_at") if "expires_at" in raw else raw.get("expiresAt"),
            f"items[{index}].expires_at",
        )
        if bad:
            return bad
        if expires_at is not None:
            item["expiresAt"] = expires_at
        items.append(item)

    body: Dict[str, Any] = {"items": items}
    if default_password is not None:
        body["defaultPassword"] = default_password
    if default_package_id is not None:
        body["defaultBillingPackageId"] = default_package_id
    if default_expires is not None:
        body["defaultExpiresAt"] = default_expires
    return _backend_request("POST", "/api/org/users/batch-import", body=body)


def _handle_reset_user_password(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    user_id, bad = _parse_positive_id(args.get("user_id"), "user_id")
    if bad:
        return bad
    password, bad = _require_nonempty_str(args.get("password"), "password", max_len=64)
    if bad:
        return bad
    # Role of target is unknown here; apply the stricter account rule when
    # password is not a 6-digit pin, otherwise allow student pin format.
    if _STUDENT_PIN_RE.fullmatch(password.strip()):
        pw_err = _validate_password_for_role("STUDENT", password)
    else:
        pw_err = _validate_password_for_role("TEACHER", password)
    if pw_err:
        return pw_err
    return _backend_request(
        "PUT",
        f"/api/org/users/{user_id}/password",
        body={"password": password.strip()},
    )


def _handle_set_user_enabled(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    user_id, bad = _parse_positive_id(args.get("user_id"), "user_id")
    if bad:
        return bad
    if "enabled" not in args or not isinstance(args.get("enabled"), bool):
        return tool_error("enabled 必须为 boolean", code=400)
    enabled = bool(args.get("enabled"))
    if not enabled:
        gate = _gate_destructive(
            args,
            action="停用账号",
            summary=f"org_set_user_enabled(user_id={user_id}, enabled=false)",
            pattern_key="org_ops:disable_user",
            target_id=user_id,
        )
        if gate:
            return gate
    return _backend_request(
        "PUT",
        f"/api/org/users/{user_id}/enabled",
        body={"enabled": enabled},
    )


def _handle_set_user_expires_at(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    user_id, bad = _parse_positive_id(args.get("user_id"), "user_id")
    if bad:
        return bad
    # null clears unlimited; empty string rejected
    if "expires_at" not in args:
        return tool_error("缺少参数 expires_at（传 null 表示不限期）", code=400)
    raw = args.get("expires_at")
    if raw is None:
        body: Dict[str, Any] = {"expiresAt": None}
    else:
        expires_at, bad = _optional_iso_instant(raw, "expires_at")
        if bad:
            return bad
        body = {"expiresAt": expires_at}
    return _backend_request(
        "PUT",
        f"/api/org/users/{user_id}/expires-at",
        body=body,
    )


def _handle_list_billing_packages(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/billing/packages")


def _build_billing_package_body(args: dict, *, for_update: bool) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    name, bad = _require_nonempty_str(args.get("name"), "name", max_len=64)
    if bad:
        return None, bad

    allowance, bad = _optional_int(args.get("monthly_credit_allowance"), "monthly_credit_allowance")
    if bad:
        return None, bad
    if allowance is None:
        return None, tool_error("缺少参数 monthly_credit_allowance", code=400)
    if allowance < 1:
        return None, tool_error("monthly_credit_allowance 须 ≥ 1", code=400)

    body: Dict[str, Any] = {
        "name": name,
        "monthlyCreditAllowance": allowance,
    }

    sort_order, bad = _optional_int(args.get("sort_order"), "sort_order")
    if bad:
        return None, bad
    if sort_order is not None:
        body["sortOrder"] = sort_order

    for flag, key in (
        ("allow_image", "allowImage"),
        ("allow_music", "allowMusic"),
        ("allow_video", "allowVideo"),
        ("allow_podcast", "allowPodcast"),
    ):
        if flag in args and args.get(flag) is not None:
            if not isinstance(args.get(flag), bool):
                return None, tool_error(f"{flag} 必须为 boolean", code=400)
            body[key] = bool(args.get(flag))

    if for_update and "enabled" in args and args.get("enabled") is not None:
        if not isinstance(args.get("enabled"), bool):
            return None, tool_error("enabled 必须为 boolean", code=400)
        body["enabled"] = bool(args.get("enabled"))

    return body, None


def _handle_create_billing_package(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    body, bad = _build_billing_package_body(args, for_update=False)
    if bad:
        return bad
    assert body is not None
    return _backend_request("POST", "/api/org/billing/packages", body=body)


def _handle_update_billing_package(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    package_id, bad = _parse_positive_id(args.get("package_id"), "package_id")
    if bad:
        return bad
    body, bad = _build_billing_package_body(args, for_update=True)
    if bad:
        return bad
    assert body is not None
    return _backend_request("PUT", f"/api/org/billing/packages/{package_id}", body=body)


def _handle_assign_user_billing_package(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    user_id, bad = _parse_positive_id(args.get("user_id"), "user_id")
    if bad:
        return bad
    if "billing_package_id" not in args:
        return tool_error("缺少参数 billing_package_id（传 null 表示取消套餐）", code=400)
    raw = args.get("billing_package_id")
    if raw is None or raw == "":
        gate = _gate_destructive(
            args,
            action="取消用户套餐",
            summary=f"org_assign_user_billing_package(user_id={user_id}, billing_package_id=null)",
            pattern_key="org_ops:clear_user_package",
            target_id=user_id,
        )
        if gate:
            return gate
        body: Dict[str, Any] = {"billingPackageId": None}
    else:
        package_id, bad = _parse_positive_id(raw, "billing_package_id")
        if bad:
            return bad
        body = {"billingPackageId": package_id}
    return _backend_request(
        "PUT",
        f"/api/org/users/{user_id}/billing-package",
        body=body,
    )


def _handle_add_class_members(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    raw_ids = args.get("user_ids")
    if not isinstance(raw_ids, list) or not raw_ids:
        return tool_error("user_ids 不能为空", code=400)
    if len(raw_ids) > 200:
        return tool_error("单次最多添加 200 名成员", code=400)
    user_ids: List[int] = []
    for index, raw in enumerate(raw_ids, start=1):
        uid, bad = _parse_positive_id(raw, f"user_ids[{index}]")
        if bad:
            return bad
        assert uid is not None
        user_ids.append(uid)
    return _backend_request(
        "POST",
        f"/api/org/classes/{class_id}/members",
        body={"userIds": user_ids},
    )


def _handle_remove_class_member(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    class_id, bad = _parse_positive_id(args.get("class_id"), "class_id")
    if bad:
        return bad
    user_id, bad = _parse_positive_id(args.get("user_id"), "user_id")
    if bad:
        return bad
    gate = _gate_destructive(
        args,
        action="移出班级成员",
        summary=f"org_remove_class_member(class_id={class_id}, user_id={user_id})",
        pattern_key="org_ops:remove_class_member",
        target_id=user_id,
    )
    if gate:
        return gate
    return _backend_request(
        "DELETE",
        f"/api/org/classes/{class_id}/members/{user_id}",
    )


# ---------------------------------------------------------------------------
# Handlers — hackathon
# ---------------------------------------------------------------------------


def _handle_hackathon_config(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/org/hackathon/config")


def _handle_set_hackathon_campus_visibility(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    if "visible_to_students" not in args or not isinstance(args.get("visible_to_students"), bool):
        return tool_error("visible_to_students 必须为 boolean", code=400)
    return _backend_request(
        "PUT",
        "/api/org/hackathon/campus-visibility",
        body={"visibleToStudents": bool(args.get("visible_to_students"))},
    )


def _handle_list_hackathon_works(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    return _backend_request("GET", "/api/org/hackathon/works")


def _handle_get_hackathon_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_MEMBER)
    if err:
        return err
    work_id, bad = _parse_positive_id(args.get("work_id") or args.get("published_work_id"), "work_id")
    if bad:
        return bad
    return _backend_request("GET", f"/api/org/hackathon/works/{work_id}")


def _handle_list_hackathon_submissions(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    return _backend_request("GET", "/api/org/hackathon/submissions")


def _handle_nominate_hackathon_work(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    work_id, bad = _parse_positive_id(
        args.get("published_work_id") or args.get("work_id"),
        "published_work_id",
    )
    if bad:
        return bad
    return _backend_request(
        "POST",
        "/api/org/hackathon/submissions",
        body={"publishedWorkId": work_id},
    )


def _handle_withdraw_hackathon_submission(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    submission_id, bad = _parse_positive_id(args.get("submission_id"), "submission_id")
    if bad:
        return bad
    gate = _gate_destructive(
        args,
        action="撤回黑客松提名",
        summary=f"org_withdraw_hackathon_submission(submission_id={submission_id})",
        pattern_key="org_ops:withdraw_hackathon",
        target_id=submission_id,
    )
    if gate:
        return gate
    return _backend_request("DELETE", f"/api/org/hackathon/submissions/{submission_id}")


def _handle_org_usage_overview(args: dict, **_kwargs) -> str:
    err = _require_role(_ROLE_TEACHER_PLUS)
    if err:
        return err
    days, bad = _optional_int(args.get("days"), "days")
    if bad:
        return bad
    query = {"days": days} if days is not None else None
    return _backend_request("GET", "/api/org/billing/usage-overview", query=query)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

def _schema(name: str, description: str, properties: Dict[str, Any], required: Optional[List[str]] = None) -> dict:
    return {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": properties,
            "required": required or [],
            "additionalProperties": False,
        },
    }


_TOOLS: List[Tuple[str, dict, Callable, Callable]] = [
    (
        "org_me_usage_overview",
        _schema(
            "org_me_usage_overview",
            "查询当前登录用户的用量概览（积分余额、本月已用等）。",
            {"days": {"type": "integer", "description": "统计最近 N 天，可选"}},
        ),
        _handle_me_usage_overview,
        _check_member,
    ),
    (
        "org_me_usage_records",
        _schema(
            "org_me_usage_records",
            "分页查询当前登录用户的用量明细记录。",
            {
                "days": {"type": "integer"},
                "page": {"type": "integer"},
                "pageSize": {"type": "integer"},
            },
        ),
        _handle_me_usage_records,
        _check_member,
    ),
    (
        "org_list_published_works",
        _schema(
            "org_list_published_works",
            "浏览机构作品社区已发布作品列表。",
            {
                "sort": {
                    "type": "string",
                    "enum": ["latest", "hot"],
                    "description": "排序：latest（默认）或 hot",
                }
            },
        ),
        _handle_list_published_works,
        _check_member,
    ),
    (
        "org_get_published_work",
        _schema(
            "org_get_published_work",
            "按作品 ID 获取机构社区作品详情。",
            {"work_id": {"type": "integer", "description": "作品 ID"}},
            ["work_id"],
        ),
        _handle_get_published_work,
        _check_member,
    ),
    (
        "org_toggle_work_like",
        _schema(
            "org_toggle_work_like",
            "切换对机构社区作品的点赞状态。",
            {"work_id": {"type": "integer"}},
            ["work_id"],
        ),
        _handle_toggle_work_like,
        _check_member,
    ),
    (
        "org_toggle_work_favorite",
        _schema(
            "org_toggle_work_favorite",
            "切换对机构社区作品的收藏状态。",
            {"work_id": {"type": "integer"}},
            ["work_id"],
        ),
        _handle_toggle_work_favorite,
        _check_member,
    ),
    (
        "org_list_my_published_works",
        _schema(
            "org_list_my_published_works",
            "列出当前用户已发布到社区的作品（含已下架）。不含尚未发布的云端草稿——云端列表用 org_list_cloud_projects。",
            {},
        ),
        _handle_list_my_published_works,
        _check_member,
    ),
    (
        "org_get_cloud_storage",
        _schema(
            "org_get_cloud_storage",
            "查询当前用户云端作品空间用量（配额与已用容量）。",
            {},
        ),
        _handle_get_cloud_storage,
        _check_member,
    ),
    (
        "org_list_cloud_projects",
        _schema(
            "org_list_cloud_projects",
            (
                "列出当前用户云端作品/草稿（可分页、按类型/关键词/上传状态筛选）。"
                "发布到社区前先在此查找已上传完成的 project_id。"
            ),
            {
                "page": {"type": "integer"},
                "page_size": {"type": "integer"},
                "project_type": {"type": "string"},
                "keyword": {"type": "string"},
                "upload_status": {"type": "string"},
            },
        ),
        _handle_list_cloud_projects,
        _check_member,
    ),
    (
        "org_get_cloud_project",
        _schema(
            "org_get_cloud_project",
            "获取单个云端作品详情（含下载链接等）。",
            {"project_id": {"type": "integer"}},
            ["project_id"],
        ),
        _handle_get_cloud_project,
        _check_member,
    ),
    (
        "org_list_cloud_project_files",
        _schema(
            "org_list_cloud_project_files",
            (
                "列出文件夹类云端作品的站点文件清单。"
                "可传 revision 查看某一同步版本的文件列表（先 org_list_cloud_sync_versions）。"
            ),
            {
                "project_id": {"type": "integer"},
                "revision": {
                    "type": "integer",
                    "description": "可选：同步版本号，查看历史版文件清单",
                },
            },
            ["project_id"],
        ),
        _handle_list_cloud_project_files,
        _check_member,
    ),
    (
        "org_list_cloud_sync_versions",
        _schema(
            "org_list_cloud_sync_versions",
            (
                "列出云端草稿的同步版本记录（含 revision、备注、大小、时间）。"
                "用户问「云端有哪些版本 / 上次同步备注」时用本工具。"
            ),
            {"project_id": {"type": "integer"}},
            ["project_id"],
        ),
        _handle_list_cloud_sync_versions,
        _check_member,
    ),
    (
        "org_delete_cloud_sync_version",
        _schema(
            "org_delete_cloud_sync_version",
            (
                "删除云端草稿的某一个同步版本（释放空间）。"
                "破坏性操作：必须 confirm=true 且 confirm_id=revision。"
            ),
            {
                "project_id": {"type": "integer"},
                "revision": {"type": "integer"},
                **_confirm_props(need_id=True),
            },
            ["project_id", "revision", "confirm", "confirm_id"],
        ),
        _handle_delete_cloud_sync_version,
        _check_member,
    ),
    (
        "org_create_cloud_project",
        _schema(
            "org_create_cloud_project",
            (
                "存云端 / 发布到社区的第一步：在云端登记作品元数据，返回 project_id。"
                "单文件 HTML/Python 等：下一步 org_upload_cloud_project_content，再 org_publish_cloud_project。"
                "文件夹站点：org_upload_cloud_site_file → org_complete_cloud_site_upload → org_publish_cloud_project。"
            ),
            {
                "relative_path": {"type": "string"},
                "project_type": {"type": "string"},
                "title": {"type": "string"},
                "mime_type": {"type": "string"},
                "byte_size": {"type": "integer"},
            },
            ["relative_path", "project_type"],
        ),
        _handle_create_cloud_project,
        _check_member,
    ),
    (
        "org_upload_cloud_project_content",
        _schema(
            "org_upload_cloud_project_content",
            (
                "存云端第二步（单文件）：上传 HTML/Python/图片等内容到已登记的云端作品。"
                "优先传 file_path 读本地文件（与右侧文件树「发布作品」一致，单文件上限 100MB）；"
                "也可传 content / content_base64。可选 remark 写入本次同步备注（最多 80 字）。"
                "上传成功后再用 org_publish_cloud_project 发到社区。"
            ),
            {
                "project_id": {"type": "integer"},
                "file_path": {"type": "string", "description": "本地文件绝对路径（推荐）"},
                "content": {"type": "string"},
                "content_base64": {"type": "string"},
                "mime_type": {"type": "string"},
                "remark": {
                    "type": "string",
                    "description": "可选：本次同步备注（最多 80 字，出现在云端版本记录）",
                },
            },
            ["project_id"],
        ),
        _handle_upload_cloud_project_content,
        _check_member,
    ),
    (
        "org_upload_cloud_site_file",
        _schema(
            "org_upload_cloud_site_file",
            (
                "存云端：上传文件夹云端作品中的一个站点文件。"
                "优先 file_path 读本地文件（单文件上限 100MB，与桌面一致）；也可 content / content_base64。"
            ),
            {
                "project_id": {"type": "integer"},
                "relative_path": {"type": "string"},
                "file_path": {"type": "string", "description": "本地文件绝对路径（推荐）"},
                "content": {"type": "string"},
                "content_base64": {"type": "string"},
                "mime_type": {"type": "string"},
            },
            ["project_id", "relative_path"],
        ),
        _handle_upload_cloud_site_file,
        _check_member,
    ),
    (
        "org_complete_cloud_site_upload",
        _schema(
            "org_complete_cloud_site_upload",
            (
                "存云端：标记文件夹云端作品上传完成（可指定入口页），完成后即可 org_publish_cloud_project。"
                "可选 remark 写入本次同步备注（最多 80 字）。"
            ),
            {
                "project_id": {"type": "integer"},
                "entry_relative_path": {"type": "string"},
                "remark": {
                    "type": "string",
                    "description": "可选：本次同步备注（最多 80 字）",
                },
            },
            ["project_id"],
        ),
        _handle_complete_cloud_site_upload,
        _check_member,
    ),
    (
        "org_publish_cloud_project",
        _schema(
            "org_publish_cloud_project",
            (
                "【发布新作品到社区】将已上传完成的云端作品首次发布到机构社区（默认 scope=ORG）。"
                "用户说「发布到社区 / 发布作品 / 发到社区」且作品尚未发布时用本工具，不要用 org_republish_my_work。"
                "若还没有云端 project：先 org_create_cloud_project → 上传内容 → 再调用本工具。"
                "封面优先级：cover_file_path > series_id 课包封面 > source_file_path 同目录 {stem}-cover.png / 图片原图 >"
                "HTML 等默认生成标题封面（auto_cover=true）。一键成课关联课堂成果前请先上传课包封面，发布时传 series_id。"
            ),
            {
                "project_id": {"type": "integer"},
                "title": {"type": "string"},
                "description": {"type": "string"},
                "scope": {"type": "string", "description": "ORG 或 PLATFORM（全站需超管）"},
                "series_id": {
                    "type": "integer",
                    "description": "可选：已有课包 ID；无本地封面时复用该课包 coverImageUrl 作为作品封面",
                },
                "cover_file_path": {"type": "string", "description": "封面图本地路径（JPG/PNG/WebP/GIF，≤5MB）"},
                "source_file_path": {
                    "type": "string",
                    "description": "源作品本地路径，用于查找 {stem}-cover.png 或图片原图作封面",
                },
                "auto_cover": {
                    "type": "boolean",
                    "description": "无显式封面时自动补封面，默认 true",
                },
            },
            ["project_id"],
        ),
        _handle_publish_cloud_project,
        _check_member,
    ),
    (
        "org_upload_my_work_cover",
        _schema(
            "org_upload_my_work_cover",
            (
                "仅为当前登录用户自己的社区作品上传/更换封面（JPG/PNG/WebP/GIF，≤5MB）。"
                "禁止用于其他作者的作品；若 work_id 不属于自己会返回 403。"
            ),
            {
                "work_id": {"type": "integer"},
                "cover_file_path": {"type": "string"},
            },
            ["work_id", "cover_file_path"],
        ),
        _handle_upload_my_work_cover,
        _check_member,
    ),
    (
        "org_update_my_work",
        _schema(
            "org_update_my_work",
            (
                "仅更新当前登录用户自己作品的标题或简介。"
                "禁止修改其他作者的作品；请先 org_list_my_published_works 确认 work_id。"
            ),
            {
                "work_id": {"type": "integer"},
                "title": {"type": "string"},
                "description": {"type": "string"},
            },
            ["work_id"],
        ),
        _handle_update_my_work,
        _check_member,
    ),
    (
        "org_republish_my_work",
        _schema(
            "org_republish_my_work",
            (
                "重新上架当前用户自己已下架的社区作品。"
                "首次发布请用 org_publish_cloud_project；不能操作他人作品。"
            ),
            {"work_id": {"type": "integer"}},
            ["work_id"],
        ),
        _handle_republish_my_work,
        _check_member,
    ),
    (
        "org_unpublish_my_work",
        _schema(
            "org_unpublish_my_work",
            (
                "下架当前用户自己的已发布作品。"
                "破坏性操作：必须 confirm=true 且 confirm_id=work_id。"
                "不能下架他人作品；教师审核下架请用 org_moderate_unpublish_work。"
            ),
            {
                "work_id": {"type": "integer"},
                **_confirm_props(need_id=True),
            },
            ["work_id", "confirm", "confirm_id"],
        ),
        _handle_unpublish_my_work,
        _check_member,
    ),
    (
        "org_active_lesson_prompts",
        _schema(
            "org_active_lesson_prompts",
            "获取当前活跃上课课时的提示词包（无课时时 packs 为空）。",
            {},
        ),
        _handle_active_lesson_prompts,
        _check_member,
    ),
    (
        "org_active_lesson_outcomes",
        _schema(
            "org_active_lesson_outcomes",
            "获取当前活跃上课课时的示范成果作品。",
            {},
        ),
        _handle_active_lesson_outcomes,
        _check_member,
    ),
    (
        "org_list_knowledge_bases",
        _schema(
            "org_list_knowledge_bases",
            "列出当前账号可用的知识库目录（平台已登记、已启用且有权访问的库）。",
            {},
        ),
        _handle_list_knowledge_bases,
        _check_member,
    ),
    (
        "org_search_knowledge_base",
        _schema(
            "org_search_knowledge_base",
            (
                "从已授权知识库检索相关内容（词表、文档片段、规范说明等）。"
                "做项目前先 list 再 search；优先指定 kb_codes 控制范围。"
            ),
            {
                "question": {"type": "string", "description": "检索问题，如「一年级 Unit1 有哪些单词」"},
                "kb_codes": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选，知识库 code 列表，如 [\"jt-en-2024-g3-vol1\"]",
                },
                "top_k": {"type": "integer", "description": "可选，返回片段数量，默认 5"},
            },
            ["question"],
        ),
        _handle_search_knowledge_base,
        _check_member,
    ),
    (
        "org_list_work_files",
        _schema(
            "org_list_work_files",
            "列出已发布多文件作品（如 Arduino 项目）的文件清单。",
            {"work_id": {"type": "integer"}},
            ["work_id"],
        ),
        _handle_list_work_files,
        _check_member,
    ),
    (
        "org_get_work_file_source",
        _schema(
            "org_get_work_file_source",
            "读取已发布作品中某个相对路径文件的源码文本（支持中文文件名）。",
            {
                "work_id": {"type": "integer"},
                "relative_path": {
                    "type": "string",
                    "description": "相对路径，例如 电位器曲线.ino 或 plotter.py",
                },
            },
            ["work_id", "relative_path"],
        ),
        _handle_get_work_file_source,
        _check_member,
    ),
    (
        "org_list_course_series",
        _schema(
            "org_list_course_series",
            (
                "列出机构可见课包（教师/管理员）。"
                "本校课库：管理员可见全部；老师可见自己创建的 + 他人已发布的。"
                "响应含 canMaintain：仅创建者/管理员为 true。"
            ),
            {},
        ),
        _handle_list_course_series,
        _check_teacher_plus,
    ),
    (
        "org_get_course_series",
        _schema(
            "org_get_course_series",
            "获取课包详情（含课时与资源，教师/管理员）。",
            {"series_id": {"type": "integer"}},
            ["series_id"],
        ),
        _handle_get_course_series,
        _check_teacher_plus,
    ),
    (
        "org_course_distill_settings",
        _schema(
            "org_course_distill_settings",
            "校验一键成课是否启用（enabled）。写作规范以本地 vibe-lesson-distill 技能为准；勿把返回的提示词字段当生成依据。",
            {},
        ),
        _handle_course_distill_settings,
        _check_teacher_plus,
    ),
    (
        "org_import_distilled_course",
        _schema(
            "org_import_distilled_course",
            (
                "将 Markdown 教案与 HTML 课件 zip 写入机构课库。"
                "不传 series_id：新建课包+第 1 课时；传 series_id：原地更新该课包内某一课时（默认第一课时，可传 lesson_id）。"
                "同一课包要挂多节课：先 org_create_course_lesson 拿到 lesson_id，再对本工具传 series_id+lesson_id。"
                "须先 org_course_distill_settings 校验已启用；按 vibe-lesson-distill 技能生成；优先传 slides_html_zip_path。"
            ),
            {
                "title": {"type": "string", "description": "课包标题"},
                "description": {"type": "string", "description": "课包简介（可选）"},
                "series_id": {
                    "type": "integer",
                    "description": "可选。传入则原地更新该课包资源，不新建课包",
                },
                "lesson_id": {
                    "type": "integer",
                    "description": "可选。与 series_id 联用，指定更新哪一课时；缺省为第一课时",
                },
                "lesson_title": {"type": "string", "description": "课时标题"},
                "lesson_summary": {"type": "string", "description": "课时摘要（可选）"},
                "suggested_minutes": {"type": "integer", "description": "建议课时分钟数"},
                "estimated_credits": {"type": "integer", "description": "预估积分"},
                "lesson_plan_markdown": {
                    "type": "string",
                    "description": "Markdown 教案全文",
                },
                "slides_html_zip_path": {
                    "type": "string",
                    "description": "本地 HTML 课件 zip 路径（推荐）",
                },
                "slides_html_zip_base64": {
                    "type": "string",
                    "description": "可选：HTML 课件 zip 的 base64（勿含 data: 前缀）",
                },
                "slides_html_file_name": {
                    "type": "string",
                    "description": "zip 文件名，默认 课件.zip",
                },
                "slides_pptx_base64": {
                    "type": "string",
                    "description": "兼容可选：PPTX 的 base64",
                },
                "slides_file_name": {
                    "type": "string",
                    "description": "PPTX 文件名，默认 课件.pptx",
                },
            },
            ["title", "lesson_title", "lesson_plan_markdown"],
        ),
        _handle_import_distilled_course,
        _check_teacher_plus,
    ),
    (
        "org_upload_course_series_cover",
        _schema(
            "org_upload_course_series_cover",
            (
                "为本机构课包上传/更换封面（JPG/PNG/WebP/GIF，≤5MB）。"
                "仅课包创建者或机构管理员可操作；对应 PUT /api/org/course-library/{seriesId}/cover。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "cover_file_path": {
                    "type": "string",
                    "description": "本地封面图路径",
                },
            },
            ["series_id", "cover_file_path"],
        ),
        _handle_upload_course_series_cover,
        _check_teacher_plus,
    ),
    (
        "org_clear_course_series_cover",
        _schema(
            "org_clear_course_series_cover",
            "清除本机构课包封面。",
            {"series_id": {"type": "integer", "description": "课包 ID"}},
            ["series_id"],
        ),
        _handle_clear_course_series_cover,
        _check_teacher_plus,
    ),
    (
        "org_update_course_series",
        _schema(
            "org_update_course_series",
            (
                "更新本机构课包元信息：标题、简介、版本、发布状态（DRAFT/PUBLISHED/ARCHIVED）。"
                "至少传一项；仅创建者或机构管理员可维护。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "title": {"type": "string", "description": "课包标题（可选）"},
                "description": {"type": "string", "description": "课包简介（可选，传空串可清空）"},
                "version": {"type": "string", "description": "版本号（可选）"},
                "status": {
                    "type": "string",
                    "description": "DRAFT / PUBLISHED / ARCHIVED（可选）",
                },
            },
            ["series_id"],
        ),
        _handle_update_course_series,
        _check_teacher_plus,
    ),
    (
        "org_create_course_lesson",
        _schema(
            "org_create_course_lesson",
            (
                "在已有机构课包下新增一节课时（不新建课包）。"
                "多节课场景：对本课包反复调用本工具拿到各 lesson_id，再分别写入教案/课件/成果。"
                "不传 sort_order 时自动排在现有课时之后。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "title": {"type": "string", "description": "课时标题"},
                "summary": {"type": "string", "description": "课时摘要（可选）"},
                "sort_order": {
                    "type": "integer",
                    "description": "排序（可选，默认接在现有课时后）",
                },
                "suggested_minutes": {
                    "type": "integer",
                    "description": "建议分钟数（可选，默认 90）",
                },
                "estimated_credits": {"type": "integer", "description": "预估积分（可选）"},
                "status": {
                    "type": "string",
                    "description": "DRAFT / PUBLISHED / ARCHIVED（可选，默认 DRAFT）",
                },
            },
            ["series_id", "title"],
        ),
        _handle_create_course_lesson,
        _check_teacher_plus,
    ),
    (
        "org_update_course_lesson",
        _schema(
            "org_update_course_lesson",
            "更新已有课时元信息（标题/摘要/排序/分钟/积分/状态）。不改教案与课件内容。",
            {
                "lesson_id": {"type": "integer", "description": "课时 ID"},
                "title": {"type": "string", "description": "课时标题"},
                "summary": {"type": "string", "description": "课时摘要（可选）"},
                "sort_order": {"type": "integer", "description": "排序（≥1）"},
                "suggested_minutes": {"type": "integer", "description": "建议分钟数（≥1）"},
                "estimated_credits": {"type": "integer", "description": "预估积分（可选）"},
                "status": {
                    "type": "string",
                    "description": "DRAFT / PUBLISHED / ARCHIVED（可选）",
                },
            },
            ["lesson_id", "title", "sort_order", "suggested_minutes"],
        ),
        _handle_update_course_lesson,
        _check_teacher_plus,
    ),
    (
        "org_delete_course_lesson",
        _schema(
            "org_delete_course_lesson",
            (
                "删除课包内某一课时及其资源（不可恢复）。"
                "已入驻或审核中的广场课包不可删课时，须先撤回广场。"
                "须 confirm=true 且 confirm_id=lesson_id。"
            ),
            {
                "lesson_id": {"type": "integer", "description": "课时 ID"},
                **_confirm_props(need_id=True),
            },
            ["lesson_id", "confirm", "confirm_id"],
        ),
        _handle_delete_course_lesson,
        _check_teacher_plus,
    ),
    (
        "org_update_course_lesson_plan",
        _schema(
            "org_update_course_lesson_plan",
            (
                "更新课包内某一课时的 Markdown 教案（不改课件）。"
                "可传 lesson_id；缺省为第一课时。可顺带改课时标题/摘要。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "lesson_id": {
                    "type": "integer",
                    "description": "可选。指定课时；缺省第一课时",
                },
                "lesson_plan_markdown": {
                    "type": "string",
                    "description": "Markdown 教案全文",
                },
                "lesson_title": {"type": "string", "description": "课时标题（可选）"},
                "lesson_summary": {"type": "string", "description": "课时摘要（可选）"},
            },
            ["series_id", "lesson_plan_markdown"],
        ),
        _handle_update_course_lesson_plan,
        _check_teacher_plus,
    ),
    (
        "org_update_course_slides",
        _schema(
            "org_update_course_slides",
            (
                "更新课包内某一课时的 HTML 课件 zip（不改教案）。"
                "可传 lesson_id；缺省为第一课时。优先传 slides_html_zip_path。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "lesson_id": {
                    "type": "integer",
                    "description": "可选。指定课时；缺省第一课时",
                },
                "slides_html_zip_path": {
                    "type": "string",
                    "description": "本地 HTML 课件 zip 路径（推荐）",
                },
                "slides_html_zip_base64": {
                    "type": "string",
                    "description": "可选：HTML 课件 zip 的 base64",
                },
                "slides_html_file_name": {
                    "type": "string",
                    "description": "zip 文件名（可选）",
                },
                "slides_pptx_base64": {
                    "type": "string",
                    "description": "兼容可选：PPTX base64",
                },
                "slides_file_name": {
                    "type": "string",
                    "description": "PPTX 文件名（可选）",
                },
            },
            ["series_id"],
        ),
        _handle_update_course_slides,
        _check_teacher_plus,
    ),
    (
        "org_update_course_outcomes",
        _schema(
            "org_update_course_outcomes",
            (
                "更新课包内某一课时的「课堂成果」：关联已发布到社区的作品（整体替换成果列表）。"
                "可传 lesson_id；缺省为第一课时。"
                "作品须先发布到社区（org_publish_cloud_project）拿到 published_work_id，"
                "且状态为已发布（若平台开启发布审核，作品在待审核期间无法关联）。"
            ),
            {
                "series_id": {"type": "integer", "description": "课包 ID"},
                "lesson_id": {
                    "type": "integer",
                    "description": "可选。指定课时；缺省第一课时",
                },
                "outcomes": {
                    "type": "array",
                    "description": "成果列表（最多 20 件），每件至少含 published_work_id",
                    "items": {
                        "type": "object",
                        "properties": {
                            "published_work_id": {
                                "type": "integer",
                                "description": "社区作品 ID（须已发布）",
                            },
                            "title": {
                                "type": "string",
                                "description": "成果展示标题（可选，默认取作品标题）",
                            },
                            "description": {
                                "type": "string",
                                "description": "成果说明（可选）",
                            },
                        },
                        "required": ["published_work_id"],
                    },
                },
                "title": {"type": "string", "description": "成果包标题（可选，默认「课堂成果」）"},
            },
            ["series_id", "outcomes"],
        ),
        _handle_update_course_outcomes,
        _check_teacher_plus,
    ),
    (
        "org_list_classes",
        _schema(
            "org_list_classes",
            (
                "列出当前账号权限范围内的班级（教师/管理员，需班级权限）。"
                "机构管理员看全机构；老师只看自己担任负责老师的班级。"
            ),
            {},
        ),
        _handle_list_classes,
        _check_teacher_plus,
    ),
    (
        "org_get_class",
        _schema(
            "org_get_class",
            (
                "获取班级详情（成员、关联课包、上课状态）。"
                "老师仅可查看自己负责的班级。"
            ),
            {"class_id": {"type": "integer"}},
            ["class_id"],
        ),
        _handle_get_class,
        _check_teacher_plus,
    ),
    (
        "org_create_class",
        _schema(
            "org_create_class",
            (
                "新建班级（需班级管理权限）。"
                "机构管理员可指定任意负责老师；老师创建时只能以自己为负责老师。"
                "usage_mode：CLASS_ONLY=仅上课可用 / ALWAYS=始终可用。"
            ),
            {
                "name": {"type": "string", "description": "班级名称"},
                "teacher_user_id": {
                    "type": "integer",
                    "description": (
                        "班主任用户 ID。"
                        "老师调用时须为自己的 userId（或不传则后端强制为自己）。"
                    ),
                },
                "usage_mode": {
                    "type": "string",
                    "enum": ["CLASS_ONLY", "ALWAYS"],
                    "description": "默认 CLASS_ONLY",
                },
                "series_id": {
                    "type": "integer",
                    "description": "可选关联课包系列 ID",
                },
            },
            ["name"],
        ),
        _handle_create_class,
        _check_teacher_plus,
    ),
    (
        "org_update_class",
        _schema(
            "org_update_class",
            (
                "更新班级名称、使用模式、课包或班主任（需班级管理权限）。"
                "老师仅可更新自己负责的班级，且不能把负责老师改成别人。"
            ),
            {
                "class_id": {"type": "integer"},
                "name": {"type": "string"},
                "teacher_user_id": {"type": "integer"},
                "usage_mode": {
                    "type": "string",
                    "enum": ["CLASS_ONLY", "ALWAYS"],
                },
                "series_id": {
                    "type": ["integer", "null"],
                    "description": "课包系列 ID；传 null 可清空关联",
                },
            },
            ["class_id", "name", "teacher_user_id"],
        ),
        _handle_update_class,
        _check_teacher_plus,
    ),
    (
        "org_archive_class",
        _schema(
            "org_archive_class",
            (
                "归档班级（需班级管理权限；老师仅可归档自己负责的班）。破坏性操作："
                "confirm=true、confirm_id=class_id，且 confirm_name 须与班级实际名称完全一致。"
            ),
            {
                "class_id": {"type": "integer"},
                **_confirm_props(need_id=True, need_name=True),
            },
            ["class_id", "confirm", "confirm_id", "confirm_name"],
        ),
        _handle_archive_class,
        _check_teacher_plus,
    ),
    (
        "org_start_class_session",
        _schema(
            "org_start_class_session",
            "开始上课（可选指定课时与媒体能力开关）。",
            {
                "class_id": {"type": "integer"},
                "lesson_id": {"type": "integer"},
                "session_credit_cap": {"type": "integer"},
                "allow_image": {"type": "boolean"},
                "allow_music": {"type": "boolean"},
                "allow_video": {"type": "boolean"},
                "allow_podcast": {"type": "boolean"},
            },
            ["class_id"],
        ),
        _handle_start_class_session,
        _check_teacher_plus,
    ),
    (
        "org_end_class_session",
        _schema(
            "org_end_class_session",
            "结束一次上课会话。",
            {
                "class_id": {"type": "integer"},
                "session_id": {"type": "integer"},
            },
            ["class_id", "session_id"],
        ),
        _handle_end_class_session,
        _check_teacher_plus,
    ),
    (
        "org_moderate_unpublish_work",
        _schema(
            "org_moderate_unpublish_work",
            (
                "教师/管理员审核下架机构社区中的作品（可下架本机构其他作者的作品）。"
                "仅限下架，不能改标题/封面。"
                "破坏性操作：必须 confirm=true 且 confirm_id=work_id。"
                "普通用户下架自己的作品请用 org_unpublish_my_work。"
            ),
            {
                "work_id": {"type": "integer"},
                **_confirm_props(need_id=True),
            },
            ["work_id", "confirm", "confirm_id"],
        ),
        _handle_moderate_unpublish_work,
        _check_teacher_plus,
    ),
    (
        "org_list_users",
        _schema(
            "org_list_users",
            "列出机构账号（管理员或拥有账号权限的教师）。",
            {},
        ),
        _handle_list_users,
        _check_teacher_plus,
    ),
    (
        "org_create_user",
        _schema(
            "org_create_user",
            (
                "创建机构老师或学员账号（需账号管理权限）。"
                "学员密码须为非弱口令的 6 位数字；老师密码至少 8 位且含字母和数字。"
            ),
            {
                "login": {"type": "string", "description": "登录名 / 学号"},
                "display_name": {"type": "string", "description": "显示名称"},
                "password": {"type": "string", "description": "初始密码"},
                "role": {
                    "type": "string",
                    "enum": ["STUDENT", "TEACHER"],
                    "description": "默认 STUDENT",
                },
                "billing_package_id": {
                    "type": "integer",
                    "description": "可选积分套餐 ID，可用 org_list_billing_packages 查询",
                },
                "expires_at": {
                    "type": "string",
                    "description": "可选到期时间 ISO-8601，如 2027-01-01T00:00:00Z",
                },
                "phone": {
                    "type": "string",
                    "description": "仅老师可选；写入后仍需本人短信验证",
                },
            },
            ["login", "display_name", "password"],
        ),
        _handle_create_user,
        _check_teacher_plus,
    ),
    (
        "org_batch_import_students",
        _schema(
            "org_batch_import_students",
            "批量导入学员账号（最多 200 条；需账号管理权限）。",
            {
                "default_password": {
                    "type": "string",
                    "description": "默认 6 位数字密码；条目未单独指定 password 时必填",
                },
                "default_billing_package_id": {"type": "integer"},
                "default_expires_at": {"type": "string"},
                "items": {
                    "type": "array",
                    "description": "学员列表",
                    "items": {
                        "type": "object",
                        "properties": {
                            "login": {"type": "string"},
                            "display_name": {"type": "string"},
                            "password": {"type": "string"},
                            "billing_package_id": {"type": "integer"},
                            "expires_at": {"type": "string"},
                            "row": {"type": "integer"},
                        },
                        "required": ["login", "display_name"],
                    },
                },
            },
            ["items"],
        ),
        _handle_batch_import_students,
        _check_teacher_plus,
    ),
    (
        "org_reset_user_password",
        _schema(
            "org_reset_user_password",
            "重置机构老师/学员密码（需账号管理权限）。",
            {
                "user_id": {"type": "integer"},
                "password": {"type": "string"},
            },
            ["user_id", "password"],
        ),
        _handle_reset_user_password,
        _check_teacher_plus,
    ),
    (
        "org_set_user_enabled",
        _schema(
            "org_set_user_enabled",
            (
                "启用或停用机构老师/学员账号（需账号管理权限）。"
                "停用（enabled=false）为破坏性操作：必须 confirm=true 且 confirm_id=user_id。"
            ),
            {
                "user_id": {"type": "integer"},
                "enabled": {"type": "boolean"},
                **_confirm_props(need_id=True),
            },
            ["user_id", "enabled"],
        ),
        _handle_set_user_enabled,
        _check_teacher_plus,
    ),
    (
        "org_set_user_expires_at",
        _schema(
            "org_set_user_expires_at",
            "设置机构成员账号有效期；expires_at 传 null 表示不限期。",
            {
                "user_id": {"type": "integer"},
                "expires_at": {
                    "type": ["string", "null"],
                    "description": "ISO-8601 或 null",
                },
            },
            ["user_id", "expires_at"],
        ),
        _handle_set_user_expires_at,
        _check_teacher_plus,
    ),
    (
        "org_list_billing_packages",
        _schema(
            "org_list_billing_packages",
            "列出机构积分套餐（创建账号时可选用 billing_package_id）。",
            {},
        ),
        _handle_list_billing_packages,
        _check_teacher_plus,
    ),
    (
        "org_create_billing_package",
        _schema(
            "org_create_billing_package",
            "新建积分套餐（需套餐管理权限 ORG_BILLING_PACKAGES）。名称与月度积分必填。",
            {
                "name": {"type": "string", "description": "套餐名称"},
                "monthly_credit_allowance": {
                    "type": "integer",
                    "description": "月度积分额度，须 ≥ 1",
                },
                "sort_order": {"type": "integer"},
                "allow_image": {"type": "boolean"},
                "allow_music": {"type": "boolean"},
                "allow_video": {"type": "boolean"},
                "allow_podcast": {"type": "boolean"},
            },
            ["name", "monthly_credit_allowance"],
        ),
        _handle_create_billing_package,
        _check_teacher_plus,
    ),
    (
        "org_update_billing_package",
        _schema(
            "org_update_billing_package",
            "更新积分套餐（额度、媒体能力开关、启用状态等）。",
            {
                "package_id": {"type": "integer"},
                "name": {"type": "string"},
                "monthly_credit_allowance": {"type": "integer"},
                "enabled": {"type": "boolean"},
                "sort_order": {"type": "integer"},
                "allow_image": {"type": "boolean"},
                "allow_music": {"type": "boolean"},
                "allow_video": {"type": "boolean"},
                "allow_podcast": {"type": "boolean"},
            },
            ["package_id", "name", "monthly_credit_allowance"],
        ),
        _handle_update_billing_package,
        _check_teacher_plus,
    ),
    (
        "org_assign_user_billing_package",
        _schema(
            "org_assign_user_billing_package",
            (
                "给老师/学员分配或取消积分套餐；billing_package_id 传 null 表示取消。"
                "取消套餐为破坏性操作：必须 confirm=true 且 confirm_id=user_id。"
                "（Agent 禁止删除套餐本身，请在机构后台操作。）"
            ),
            {
                "user_id": {"type": "integer"},
                "billing_package_id": {
                    "type": ["integer", "null"],
                    "description": "套餐 ID，或 null 取消分配",
                },
                **_confirm_props(need_id=True),
            },
            ["user_id", "billing_package_id"],
        ),
        _handle_assign_user_billing_package,
        _check_teacher_plus,
    ),
    (
        "org_add_class_members",
        _schema(
            "org_add_class_members",
            "将已有用户加入班级（需班级管理权限）。常与 org_create_user 搭配。",
            {
                "class_id": {"type": "integer"},
                "user_ids": {
                    "type": "array",
                    "items": {"type": "integer"},
                    "description": "用户 ID 列表",
                },
            },
            ["class_id", "user_ids"],
        ),
        _handle_add_class_members,
        _check_teacher_plus,
    ),
    (
        "org_remove_class_member",
        _schema(
            "org_remove_class_member",
            (
                "将用户移出班级。破坏性操作：必须 confirm=true 且 confirm_id=user_id。"
            ),
            {
                "class_id": {"type": "integer"},
                "user_id": {"type": "integer"},
                **_confirm_props(need_id=True),
            },
            ["class_id", "user_id", "confirm", "confirm_id"],
        ),
        _handle_remove_class_member,
        _check_teacher_plus,
    ),
    (
        "org_hackathon_config",
        _schema(
            "org_hackathon_config",
            "查询本机构黑客松配置（赛季标题、是否对学员可见、当前账号是否可浏览）。",
            {},
        ),
        _handle_hackathon_config,
        _check_member,
    ),
    (
        "org_set_hackathon_campus_visibility",
        _schema(
            "org_set_hackathon_campus_visibility",
            "设置黑客松是否对学员可见（需机构管理员或 ORG_HACKATHON_SETTINGS 权限）。",
            {
                "visible_to_students": {
                    "type": "boolean",
                    "description": "true=学员可见；false=仅教师/管理员",
                },
            },
            ["visible_to_students"],
        ),
        _handle_set_hackathon_campus_visibility,
        _check_teacher_plus,
    ),
    (
        "org_list_hackathon_works",
        _schema(
            "org_list_hackathon_works",
            "列出已过审的黑客松作品（机构成员；学员需校区可见）。",
            {},
        ),
        _handle_list_hackathon_works,
        _check_member,
    ),
    (
        "org_get_hackathon_work",
        _schema(
            "org_get_hackathon_work",
            "获取已过审黑客松作品详情。",
            {
                "work_id": {
                    "type": "integer",
                    "description": "已发布作品 ID（publishedWorkId）",
                },
            },
            ["work_id"],
        ),
        _handle_get_hackathon_work,
        _check_member,
    ),
    (
        "org_list_hackathon_submissions",
        _schema(
            "org_list_hackathon_submissions",
            "列出本机构黑客松投稿/提名（教师或机构管理员）。",
            {},
        ),
        _handle_list_hackathon_submissions,
        _check_teacher_plus,
    ),
    (
        "org_nominate_hackathon_work",
        _schema(
            "org_nominate_hackathon_work",
            (
                "将本机构已发布作品推送到黑客松（教师或机构管理员）。"
                "作品须为 PUBLISHED，且尚未在待审/已通过流程中。"
            ),
            {
                "published_work_id": {
                    "type": "integer",
                    "description": "机构社区已发布作品 ID",
                },
            },
            ["published_work_id"],
        ),
        _handle_nominate_hackathon_work,
        _check_teacher_plus,
    ),
    (
        "org_withdraw_hackathon_submission",
        _schema(
            "org_withdraw_hackathon_submission",
            (
                "撤回待审核的黑客松提名（仅 PENDING 可撤回）。"
                "破坏性操作：必须 confirm=true 且 confirm_id=submission_id。"
            ),
            {
                "submission_id": {"type": "integer"},
                **_confirm_props(need_id=True),
            },
            ["submission_id", "confirm", "confirm_id"],
        ),
        _handle_withdraw_hackathon_submission,
        _check_teacher_plus,
    ),
    (
        "org_usage_overview",
        _schema(
            "org_usage_overview",
            "查询机构整体用量概览（非个人；需用量权限）。",
            {"days": {"type": "integer"}},
        ),
        _handle_org_usage_overview,
        _check_teacher_plus,
    ),
]


# discover_builtin_tools only detects top-level ``registry.register(...)`` Expr
# nodes (not register calls nested inside a for-loop), so register the first
# tool at module scope, then the remainder in the loop.
_ORG_OPS_READ_NAMES = frozenset({
    "org_me_usage_overview",
    "org_me_usage_records",
    "org_list_published_works",
    "org_get_published_work",
    "org_list_my_published_works",
    "org_get_cloud_storage",
    "org_list_cloud_projects",
    "org_get_cloud_project",
    "org_list_cloud_project_files",
    "org_list_cloud_sync_versions",
    "org_active_lesson_prompts",
    "org_active_lesson_outcomes",
    "org_list_knowledge_bases",
    "org_search_knowledge_base",
    "org_list_work_files",
    "org_get_work_file_source",
    "org_list_course_series",
    "org_get_course_series",
    "org_course_distill_settings",
    "org_list_classes",
    "org_get_class",
    "org_list_users",
    "org_list_billing_packages",
    "org_hackathon_config",
    "org_list_hackathon_works",
    "org_get_hackathon_work",
    "org_list_hackathon_submissions",
    "org_usage_overview",
})

_ORG_OPS_DESTRUCTIVE_TOOL_NAMES = frozenset({
    "org_unpublish_my_work",
    "org_archive_class",
    "org_moderate_unpublish_work",
    "org_set_user_enabled",
    "org_assign_user_billing_package",
    "org_remove_class_member",
    "org_withdraw_hackathon_submission",
    "org_delete_cloud_sync_version",
})


def _toolset_for(name: str) -> str:
    return "org_ops_read" if name in _ORG_OPS_READ_NAMES else "org_ops_write"


_first_name, _first_schema, _first_handler, _first_check = _TOOLS[0]
registry.register(
    name=_first_name,
    toolset=_toolset_for(_first_name),
    schema=_first_schema,
    handler=_first_handler,
    check_fn=_first_check,
    emoji="🏫",
)
for _name, _schema_obj, _handler, _check in _TOOLS[1:]:
    registry.register(
        name=_name,
        toolset=_toolset_for(_name),
        schema=_schema_obj,
        handler=_handler,
        check_fn=_check,
        emoji="🏫",
    )


ORG_OPS_TOOL_NAMES: List[str] = [name for name, *_ in _TOOLS]
ORG_OPS_READ_TOOL_NAMES: List[str] = sorted(_ORG_OPS_READ_NAMES)
ORG_OPS_WRITE_TOOL_NAMES: List[str] = sorted(
    name for name, *_ in _TOOLS if name not in _ORG_OPS_READ_NAMES
)
ORG_OPS_DESTRUCTIVE_TOOL_NAMES: List[str] = sorted(_ORG_OPS_DESTRUCTIVE_TOOL_NAMES)
