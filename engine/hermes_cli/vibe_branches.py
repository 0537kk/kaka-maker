"""Vibe product git branch policy.

User-facing installs of the AI魔法学院 engine must track **our** release
branch (``vibe/stable``), never upstream ``NousResearch/hermes-agent`` ``main``.

Maintainer workflow:
  vibe/dev    — daily integration (optional upstream merges)
  vibe/stable — what end users receive via desktop / ``hermes update``
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from urllib.parse import urlparse

VIBE_ENGINE_REPO_HTTPS = (
    os.environ.get("VIBE_ENGINE_REPO_URL", "https://gitee.com/shi-nan/vibe-agent.git").strip()
)
VIBE_RELEASE_BRANCH = os.environ.get("VIBE_ENGINE_BRANCH", "vibe/stable").strip() or "vibe/stable"
VIBE_DEV_BRANCH = os.environ.get("VIBE_ENGINE_DEV_BRANCH", "vibe/dev").strip() or "vibe/dev"

UPSTREAM_HERMES_REPO_CANONICAL = "github.com/nousresearch/hermes-agent"
UPSTREAM_HERMES_DEFAULT_BRANCH = "main"


def canonical_git_remote(url: str | None) -> str:
    if not url:
        return ""
    value = str(url).strip()
    if value.startswith("git@github.com:"):
        value = "github.com/" + value[len("git@github.com:") :]
    elif value.startswith("git@gitee.com:"):
        value = "gitee.com/" + value[len("git@gitee.com:") :]
    elif value.startswith("ssh://git@github.com/"):
        value = "github.com/" + value[len("ssh://git@github.com/") :]
    elif value.startswith("ssh://git@gitee.com/"):
        value = "gitee.com/" + value[len("ssh://git@gitee.com/") :]
    else:
        try:
            parsed = urlparse(value)
            if parsed.hostname and parsed.path:
                value = f"{parsed.hostname}{parsed.path}"
        except Exception:
            pass
    value = value.strip().rstrip("/")
    if value.endswith(".git"):
        value = value[:-4]
    return value.lower()


def vibe_engine_repo_canonical() -> str:
    return canonical_git_remote(VIBE_ENGINE_REPO_HTTPS)


def is_vibe_engine_remote(url: str | None) -> bool:
    canonical = vibe_engine_repo_canonical()
    return bool(canonical) and canonical_git_remote(url) == canonical


def is_upstream_hermes_remote(url: str | None) -> bool:
    return canonical_git_remote(url) == UPSTREAM_HERMES_REPO_CANONICAL


def git_origin_url(repo_dir: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "remote", "get-url", "origin"],
            capture_output=True,
            text=True,
            timeout=5,
            cwd=str(repo_dir),
        )
    except Exception:
        return None
    if result.returncode != 0:
        return None
    value = (result.stdout or "").strip()
    return value or None


def resolve_user_update_branch(
    *,
    origin_url: str | None = None,
    explicit: str | None = None,
) -> str:
    """Branch end-users should track for git updates."""
    if explicit and explicit.strip():
        return explicit.strip()
    if origin_url is not None and is_vibe_engine_remote(origin_url):
        return VIBE_RELEASE_BRANCH
    # Non-vibe git installs (upstream hermes dev trees) keep legacy default.
    return UPSTREAM_HERMES_DEFAULT_BRANCH


def resolve_user_update_branch_for_repo(
    repo_dir: Path,
    explicit: str | None = None,
) -> str:
    return resolve_user_update_branch(
        origin_url=git_origin_url(repo_dir),
        explicit=explicit,
    )


def origin_ref(branch: str) -> str:
    return f"origin/{branch}"


def recommended_git_update_command(origin_url: str | None) -> str:
    branch = resolve_user_update_branch(origin_url=origin_url)
    if branch == UPSTREAM_HERMES_DEFAULT_BRANCH:
        return "hermes update"
    return f"hermes update --yes --branch {branch}"


def ls_remote_release_head() -> str | None:
    """Tip SHA of the user-facing release branch on the canonical vibe remote."""
    try:
        result = subprocess.run(
            [
                "git",
                "ls-remote",
                VIBE_ENGINE_REPO_HTTPS,
                f"refs/heads/{VIBE_RELEASE_BRANCH}",
            ],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return None
    if result.returncode != 0 or not result.stdout.strip():
        return None
    return result.stdout.split()[0]
