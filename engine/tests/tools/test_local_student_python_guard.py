"""Tests for VIBE_STUDENT_PYTHON terminal guard in LocalEnvironment."""

import os
from unittest.mock import patch

from tools.environments.local import LocalEnvironment, _student_python_env_guard_prelude


class TestStudentPythonEnvGuardPrelude:
    def test_empty_when_no_desktop_env(self, monkeypatch):
        monkeypatch.delenv("VIBE_STUDENT_PYTHON", raising=False)
        monkeypatch.delenv("VIBE_STUDENT_PYTHON_SHIMS_DIR", raising=False)
        assert _student_python_env_guard_prelude() == ""

    def test_prepends_shims_and_aliases(self, tmp_path, monkeypatch):
        shims = tmp_path / "shims"
        shims.mkdir()
        student = str(tmp_path / "venv" / "bin" / "python")
        monkeypatch.setenv("VIBE_STUDENT_PYTHON_SHIMS_DIR", str(shims))
        monkeypatch.setenv("VIBE_STUDENT_PYTHON", student)

        prelude = _student_python_env_guard_prelude()

        assert str(shims) in prelude
        assert "export PATH=" in prelude
        assert f"alias python3='{student}'" in prelude or f'alias python3="{student}"' in prelude
        assert "-m pip" in prelude


class TestLocalEnvironmentStudentPythonWrap:
    def test_wrap_command_injects_guard_after_snapshot_source(self, monkeypatch):
        monkeypatch.setenv("VIBE_STUDENT_PYTHON", "/tmp/venv/bin/python")
        monkeypatch.setenv("VIBE_STUDENT_PYTHON_SHIMS_DIR", "/tmp/shims")
        os.makedirs("/tmp/shims", exist_ok=True)

        with patch.object(LocalEnvironment, "init_session", autospec=True, return_value=None):
            env = LocalEnvironment(cwd="/tmp", timeout=10)
        env._snapshot_ready = True

        wrapped = env._wrap_command("python3 -V", "/tmp")
        lines = wrapped.split("\n")

        assert lines[0].startswith("source ")
        assert "VIBE_STUDENT_PYTHON_SHIMS_DIR" not in wrapped
        assert "/tmp/shims" in lines[1]
        assert "alias python3=" in lines[1] or "alias python3=" in lines[2]
