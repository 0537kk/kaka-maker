"""Optional live smoke for org_ops against a real backend.

Skipped unless a runtime JSON file exists at one of:
  - $VIBE_SMOKE_RUNTIME_FILE (only when pytest is run outside scripts/run_tests.sh)
  - /tmp/vibe-org-ops-smoke.json

Prepare the file first (example)::

  curl -sS -X POST https://api.aimagc.cn/api/auth/login \\
    -H 'Content-Type: application/json' \\
    -d '{"login":"13800138000","password":"demo123456"}' \\
  | python3 -c '
import json,sys
d=json.load(sys.stdin)
json.dump({
  "token": d["token"],
  "backendUrl": "https://api.aimagc.cn",
  "role": d.get("role","STUDENT"),
  "orgId": d.get("orgId"),
  "userId": 2,
  "login": d.get("login"),
  "displayName": d.get("displayName"),
  "workId": 195,
  "relativePath": "电位器曲线.ino",
}, open("/tmp/vibe-org-ops-smoke.json","w"), ensure_ascii=False, indent=2)
'

Then::

  scripts/run_tests.sh tests/tools/test_org_ops_smoke.py -q
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from tools import org_ops_tool as org

_CANDIDATE_FILES = [
    Path(os.environ.get("VIBE_SMOKE_RUNTIME_FILE", "")),
    Path("/tmp/vibe-org-ops-smoke.json"),
]


def _load_smoke_config():
    for path in _CANDIDATE_FILES:
        if not path or str(path) in ("", "."):
            continue
        if path.is_file():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                continue
            if isinstance(data, dict) and data.get("token") and data.get("backendUrl"):
                return data, path
    return None, None


_CFG, _CFG_PATH = _load_smoke_config()

pytestmark = pytest.mark.skipif(
    _CFG is None,
    reason="Write /tmp/vibe-org-ops-smoke.json (see module docstring) for live smoke",
)


@pytest.fixture
def smoke_runtime(tmp_path, monkeypatch):
    assert _CFG is not None
    path = tmp_path / "vibe-org-runtime.json"
    path.write_text(
        json.dumps(
            {
                "token": _CFG["token"],
                "backendUrl": str(_CFG["backendUrl"]).rstrip("/"),
                "role": str(_CFG.get("role") or "STUDENT").upper(),
                "orgId": _CFG.get("orgId"),
                "userId": _CFG.get("userId") or 1,
                "login": _CFG.get("login") or "smoke",
                "displayName": _CFG.get("displayName") or "smoke",
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
    return _CFG


def test_list_and_get_works(smoke_runtime):
    listed = json.loads(org._handle_list_published_works({"sort": "latest"}))
    assert listed.get("success") is True, listed
    works = listed.get("data") or []
    assert isinstance(works, list)
    if not works:
        pytest.skip("org has no published works right now")

    preferred = smoke_runtime.get("workId")
    work_id = None
    if preferred is not None:
        preferred_id = int(preferred)
        if any(int(w.get("id")) == preferred_id for w in works):
            work_id = preferred_id
    if work_id is None:
        work_id = int(works[0]["id"])

    detail = json.loads(org._handle_get_published_work({"work_id": work_id}))
    assert detail.get("success") is True, detail

    files = json.loads(org._handle_list_work_files({"work_id": work_id}))
    if files.get("success"):
        assert "data" in files
    elif files.get("code") == 404:
        # Single-file / non-bundle works have no file listing.
        pass
    else:
        assert False, files


def test_like_toggle_roundtrip(smoke_runtime):
    listed = json.loads(org._handle_list_published_works({}))
    assert listed.get("success") is True, listed
    works = listed.get("data") or []
    if not works:
        pytest.skip("no published works available")
    work_id = int(works[0]["id"])
    liked = json.loads(org._handle_toggle_work_like({"work_id": work_id}))
    assert liked.get("success") is True or liked.get("code") in (401, 403), liked
    json.loads(org._handle_toggle_work_like({"work_id": work_id}))


def test_me_usage_overview(smoke_runtime):
    result = json.loads(org._handle_me_usage_overview({"days": 7}))
    assert result.get("success") is True, result


def test_chinese_source_file_when_configured(smoke_runtime):
    work_id = smoke_runtime.get("workId") or smoke_runtime.get("arduinoWorkId")
    relative = smoke_runtime.get("relativePath") or ""
    if not work_id or not relative:
        pytest.skip("Set workId + relativePath in smoke runtime JSON")
    # Probe listing first — skip cleanly when the sample work was removed.
    files = json.loads(org._handle_list_work_files({"work_id": int(work_id)}))
    if not files.get("success"):
        pytest.skip(f"sample work {work_id} unavailable: {files.get('error') or files}")
    result = json.loads(
        org._handle_get_work_file_source(
            {"work_id": int(work_id), "relative_path": str(relative)}
        )
    )
    assert result.get("success") is True, result
    assert result.get("content")


def test_republish_path_authorized_shape(smoke_runtime):
    """Call my-works list; republish only if an unpublished work exists (no force)."""
    mine = json.loads(org._handle_list_my_published_works({}))
    assert mine.get("success") is True or mine.get("code") in (401, 403), mine
    if not mine.get("success"):
        return
    works = mine.get("data") or []
    unpublished = [w for w in works if str(w.get("status") or "").upper() in ("UNPUBLISHED", "OFFLINE", "DRAFT")]
    if not unpublished:
        pytest.skip("no unpublished personal work to republish")
    work_id = int(unpublished[0]["id"])
    result = json.loads(org._handle_republish_my_work({"work_id": work_id}))
    assert result.get("success") is True or result.get("code") in (400, 403, 409), result
