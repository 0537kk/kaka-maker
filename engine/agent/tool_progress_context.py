"""Thread/context-local bridge so long-running tools can emit mid-call progress.

``tool_executor`` binds the active agent's ``tool_progress_callback`` while a
tool runs; plugins (and other handlers) call ``emit_tool_progress`` without
needing the agent object threaded through kwargs.
"""

from __future__ import annotations

import contextvars
import logging
from typing import Any, Callable, Optional

logger = logging.getLogger(__name__)

_ToolProgressCb = Callable[..., Any]
_progress_cb: contextvars.ContextVar[Optional[_ToolProgressCb]] = contextvars.ContextVar(
    "hermes_tool_progress_cb",
    default=None,
)
_progress_tool_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "hermes_tool_progress_tool_id",
    default=None,
)


def set_tool_progress_callback(
    callback: Optional[_ToolProgressCb],
    tool_call_id: Optional[str] = None,
):
    """Bind *callback* (and optional tool id) for the current context.

    Returns ``(cb_token, id_token)`` for ``reset_tool_progress_callback``.
    """
    return _progress_cb.set(callback), _progress_tool_id.set(tool_call_id)


def reset_tool_progress_callback(tokens) -> None:
    cb_token, id_token = tokens
    _progress_cb.reset(cb_token)
    _progress_tool_id.reset(id_token)


def emit_tool_progress(name: str, preview: str, **kwargs: Any) -> None:
    """Emit a ``tool.progress`` event if a callback is bound."""
    callback = _progress_cb.get()
    if not callback:
        return
    tool_id = _progress_tool_id.get()
    if tool_id and "tool_id" not in kwargs:
        kwargs["tool_id"] = tool_id
    try:
        callback("tool.progress", name, preview, None, **kwargs)
    except Exception as exc:  # noqa: BLE001
        logger.debug("tool progress emit failed: %s", exc)
