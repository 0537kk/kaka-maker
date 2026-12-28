"""Custom provider must emit DeepSeek thinking wire for org-proxied V4 models."""

from __future__ import annotations

import pytest


@pytest.fixture
def custom_profile():
    import model_tools  # noqa: F401
    import providers

    profile = providers.get_provider_profile("custom")
    assert profile is not None
    return profile


class TestCustomDeepSeekWireThroughProxy:
    def test_v4_pro_medium_effort(self, custom_profile):
        extra_body, top_level = custom_profile.build_api_kwargs_extras(
            reasoning_config={"enabled": True, "effort": "medium"},
            model="deepseek-v4-pro",
        )
        assert extra_body == {"thinking": {"type": "enabled"}}
        # Official DeepSeek efforts are low/high/max — map Hermes medium → high.
        assert top_level == {"reasoning_effort": "high"}

    def test_v4_flash_thinking_off(self, custom_profile):
        extra_body, top_level = custom_profile.build_api_kwargs_extras(
            reasoning_config={"enabled": False},
            model="deepseek-v4-flash",
        )
        assert extra_body == {"thinking": {"type": "disabled"}}
        assert top_level == {}
        assert "think" not in extra_body

    def test_effort_none_disables_thinking(self, custom_profile):
        extra_body, top_level = custom_profile.build_api_kwargs_extras(
            reasoning_config={"enabled": True, "effort": "none"},
            model="deepseek-v4-pro",
        )
        assert extra_body == {"thinking": {"type": "disabled"}}
        assert top_level == {}

    def test_non_deepseek_still_uses_ollama_think_false(self, custom_profile):
        extra_body, top_level = custom_profile.build_api_kwargs_extras(
            reasoning_config={"enabled": False},
            model="llama3.2",
        )
        assert extra_body == {"think": False}
        assert top_level == {}

    def test_non_deepseek_on_leaves_empty(self, custom_profile):
        extra_body, top_level = custom_profile.build_api_kwargs_extras(
            reasoning_config={"enabled": True, "effort": "high"},
            model="llama3.2",
        )
        assert extra_body == {}
        assert top_level == {}
