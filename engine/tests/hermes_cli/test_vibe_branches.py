"""Tests for Vibe product branch policy helpers."""

from pathlib import Path

import pytest

from hermes_cli import vibe_branches as vb


def test_vibe_engine_remote_recognizes_gitee():
    assert vb.is_vibe_engine_remote("https://gitee.com/shi-nan/vibe-agent.git")
    assert vb.is_vibe_engine_remote("git@gitee.com:shi-nan/vibe-agent.git")
    assert not vb.is_vibe_engine_remote("https://github.com/NousResearch/hermes-agent.git")


def test_resolve_user_update_branch_defaults():
    assert (
        vb.resolve_user_update_branch(
            origin_url="https://gitee.com/shi-nan/vibe-agent.git"
        )
        == vb.VIBE_RELEASE_BRANCH
    )
    assert (
        vb.resolve_user_update_branch(
            origin_url="https://github.com/NousResearch/hermes-agent.git"
        )
        == vb.UPSTREAM_HERMES_DEFAULT_BRANCH
    )
    assert vb.resolve_user_update_branch(explicit="feature/x") == "feature/x"


def test_recommended_git_update_command_for_vibe():
    cmd = vb.recommended_git_update_command("https://gitee.com/shi-nan/vibe-agent.git")
    assert cmd == f"hermes update --yes --branch {vb.VIBE_RELEASE_BRANCH}"


def test_recommended_git_update_command_for_upstream():
    cmd = vb.recommended_git_update_command("https://github.com/NousResearch/hermes-agent.git")
    assert cmd == "hermes update"
