"""Regression: Windows bootstrap must not use Git Bash MSYS tar for archives.

After PortableGit is installed, ``usr\bin`` is on PATH and ``tar`` resolves to
MSYS ``/usr/bin/tar``.  That binary treats ``-C C:\Users\...`` as a remote
host named ``C:`` and fails with ``Cannot connect to C: resolve failed``.
The installer must prefer ``%SystemRoot%\System32\tar.exe`` instead.
"""

from pathlib import Path

_INSTALL_PS1 = Path(__file__).resolve().parents[1] / "scripts" / "install.ps1"


def test_native_tar_helpers_exist():
    source = _INSTALL_PS1.read_text(encoding="utf-8")
    assert "function Get-NativeTarCommand" in source
    assert "function Invoke-NativeTarExtract" in source


def test_archive_extract_uses_native_tar_helper():
    source = _INSTALL_PS1.read_text(encoding="utf-8")
    assert "Invoke-NativeTarExtract" in source
    assert "& tar -xzf" not in source, (
        "install.ps1 must not call bare `tar`; use Invoke-NativeTarExtract so "
        "PortableGit's MSYS tar is not picked up after git stage"
    )


def test_native_tar_prefers_system32_on_windows():
    source = _INSTALL_PS1.read_text(encoding="utf-8")
    start = source.index("function Get-NativeTarCommand")
    end = source.index("function Invoke-NativeTarExtract", start)
    body = source[start:end]
    assert "System32\\tar.exe" in body
    assert "Windows_NT" in body
