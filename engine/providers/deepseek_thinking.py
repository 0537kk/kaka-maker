"""DeepSeek thinking / reasoning_effort wire helpers.

DeepSeek V4 (and legacy ``deepseek-reasoner``) expect OpenAI-compat requests to
carry an explicit ``extra_body.thinking`` marker. Omitting it makes the server
default to thinking-on and then enforce ``reasoning_content`` echo-back on later
turns (HTTP 400 after tool calls).

Used by the native ``deepseek`` provider and by ``custom`` when the model id is
a DeepSeek thinking model (org desktop proxies DeepSeek via provider=custom).
"""

from __future__ import annotations

from typing import Any


def model_supports_thinking(model: str | None) -> bool:
    """DeepSeek thinking-capable model families.

    Covers V4+ (``deepseek-v4-*``, future ``deepseek-v5-*``, …), the hybrid
    ``deepseek-flash`` model, and legacy ``deepseek-reasoner``. Explicitly
    excludes V3 (``deepseek-chat``, ``deepseek-v3*``).
    """
    m = (model or "").strip().lower()
    if not m:
        return False
    if m.startswith("deepseek-v") and not m.startswith("deepseek-v3"):
        return True
    if m in {"deepseek-reasoner", "deepseek-flash"}:
        return True
    return False


def build_deepseek_thinking_extras(
    reasoning_config: dict | None = None,
    *,
    model: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return ``(extra_body, top_level)`` for DeepSeek thinking wire shape.

    Shape::

        {"thinking": {"type": "enabled"|"disabled"}}
        + optional top-level ``reasoning_effort`` when enabled.
    """
    extra_body: dict[str, Any] = {}
    top_level: dict[str, Any] = {}

    if not model_supports_thinking(model):
        return extra_body, top_level

    enabled = True
    if isinstance(reasoning_config, dict) and reasoning_config.get("enabled") is False:
        enabled = False
    if isinstance(reasoning_config, dict):
        effort_raw = (reasoning_config.get("effort") or "").strip().lower()
        if effort_raw == "none":
            enabled = False

    extra_body["thinking"] = {"type": "enabled" if enabled else "disabled"}

    if not enabled:
        return extra_body, top_level

    if not isinstance(reasoning_config, dict):
        return extra_body, top_level

    effort = (reasoning_config.get("effort") or "").strip().lower()
    # Desktop Hermes levels → DeepSeek official low/high/max
    # (https://api-docs.deepseek.com/guides/thinking_mode/).
    if effort in {"minimal", "min"}:
        top_level["reasoning_effort"] = "low"
    elif effort == "medium":
        top_level["reasoning_effort"] = "high"
    elif effort in {"xhigh", "max"}:
        top_level["reasoning_effort"] = "max"
    elif effort in {"low", "high"}:
        top_level["reasoning_effort"] = effort

    return extra_body, top_level
