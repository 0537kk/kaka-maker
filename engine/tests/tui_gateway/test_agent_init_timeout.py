"""Agent init wait bound for deferred session builds."""

import os

from tui_gateway import server


def test_resolve_agent_init_timeout_honors_env(monkeypatch):
    monkeypatch.setenv("HERMES_AGENT_INIT_TIMEOUT", "45")
    assert server._resolve_agent_init_timeout() == 45.0


def test_resolve_agent_init_timeout_windows_default(monkeypatch):
    monkeypatch.delenv("HERMES_AGENT_INIT_TIMEOUT", raising=False)
    monkeypatch.delenv("HERMES_TUI_AGENT_INIT_TIMEOUT", raising=False)
    monkeypatch.setattr(server.os, "name", "nt")
    assert server._resolve_agent_init_timeout() == 120.0


def test_resolve_agent_init_timeout_posix_default(monkeypatch):
    monkeypatch.delenv("HERMES_AGENT_INIT_TIMEOUT", raising=False)
    monkeypatch.delenv("HERMES_TUI_AGENT_INIT_TIMEOUT", raising=False)
    monkeypatch.setattr(server.os, "name", "posix")
    assert server._resolve_agent_init_timeout() == 60.0
