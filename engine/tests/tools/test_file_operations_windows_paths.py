"""Windows UNC / drive-letter paths must reach the shell with forward slashes.

Regression: ``write_file`` on a ``\\\\host\\share`` directory failed with
"No such file or directory" because the backslashes were eaten by the shell
layers the local backend wraps commands in. Forward slashes avoid that.
"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from tools.file_operations import ShellFileOperations, _normalize_windows_path_for_shell


WINDOWS = "tools.file_operations.platform.system"


@pytest.fixture()
def ops():
    return ShellFileOperations.__new__(ShellFileOperations)


class TestNormalizeWindowsPathForShell:
    def test_unc_path_uses_forward_slashes(self):
        with patch(WINDOWS, return_value="Windows"):
            assert (
                _normalize_windows_path_for_shell(r"\\desktop-j\ai共享目录测试\text.html")
                == "//desktop-j/ai共享目录测试/text.html"
            )

    def test_drive_path_uses_forward_slashes(self):
        with patch(WINDOWS, return_value="Windows"):
            assert _normalize_windows_path_for_shell(r"C:\Users\x\f.txt") == "C:/Users/x/f.txt"

    def test_mixed_unc_separators_are_normalized(self):
        with patch(WINDOWS, return_value="Windows"):
            assert _normalize_windows_path_for_shell(r"\\host/share\a\b.txt") == "//host/share/a/b.txt"

    def test_forward_slash_paths_unchanged_on_windows(self):
        with patch(WINDOWS, return_value="Windows"):
            assert _normalize_windows_path_for_shell("//desktop-j/share/a.txt") == "//desktop-j/share/a.txt"
            assert _normalize_windows_path_for_shell("/c/Users/x/a.txt") == "/c/Users/x/a.txt"

    def test_posix_path_unchanged_on_windows(self):
        with patch(WINDOWS, return_value="Windows"):
            assert _normalize_windows_path_for_shell("/home/u/a.txt") == "/home/u/a.txt"

    def test_non_windows_host_is_untouched(self):
        with patch(WINDOWS, return_value="Linux"):
            assert _normalize_windows_path_for_shell(r"\\host\share\x") == r"\\host\share\x"

    def test_empty_and_backslash_free_paths_are_untouched(self):
        with patch(WINDOWS, return_value="Windows"):
            assert _normalize_windows_path_for_shell("") == ""
            assert _normalize_windows_path_for_shell("relative/file.txt") == "relative/file.txt"


class TestExpandPathOnWindows:
    def test_expand_path_normalizes_unc(self, ops):
        with patch(WINDOWS, return_value="Windows"):
            assert ops._expand_path(r"\\desktop-j\share\a.txt") == "//desktop-j/share/a.txt"

    def test_atomic_write_script_contains_no_backslashes(self, ops):
        """The temp file / mv script built for a UNC target must not carry backslashes."""
        ops._exec = MagicMock(return_value=SimpleNamespace(exit_code=0, stdout=""))
        with patch(WINDOWS, return_value="Windows"):
            path = ops._expand_path(r"\\desktop-j\ai共享目录测试\text.html")
        ops._atomic_write(path, "hello")

        script = ops._exec.call_args.args[0]
        assert "//desktop-j/ai共享目录测试" in script
        assert "\\" not in script
