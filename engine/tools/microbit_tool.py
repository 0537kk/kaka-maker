#!/usr/bin/env python3
"""micro:bit MicroPython flash tool — uses managed uflash + MICROBIT mass-storage volume."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from tools.registry import registry, tool_error, tool_result

MANAGED_TOOLS_MISSING_MSG = (
    "Managed micro:bit tools (uflash) are not installed. "
    "Do not install via terminal (pip/brew/apt). "
    "Ask the user to click Install micro:bit tools in the .py preview pane "
    "or Settings → Developer components, then retry."
)

_MICROBIT_IMPORT_RE = re.compile(
    r"(?:^|\n)\s*(?:from\s+microbit\s+import|import\s+microbit)\b"
)


def _hermes_home() -> Path | None:
    raw = os.environ.get("HERMES_HOME", "").strip()
    return Path(raw) if raw else None


def _uflash_available() -> bool:
    try:
        import uflash  # noqa: F401

        return True
    except Exception:
        return False


def _list_microbit_mounts() -> list[str]:
    mounts: list[str] = []

    if sys.platform == "darwin":
        volumes = Path("/Volumes")
        if volumes.is_dir():
            for entry in volumes.iterdir():
                if entry.name.upper() == "MICROBIT" and entry.exists():
                    mounts.append(str(entry))
        return mounts

    if sys.platform == "win32":
        script = (
            "$ErrorActionPreference = 'SilentlyContinue'; "
            "Get-CimInstance -ClassName Win32_LogicalDisk | "
            "Where-Object { $_.VolumeName -eq 'MICROBIT' } | "
            "ForEach-Object { $_.DeviceID }"
        )
        try:
            proc = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    script,
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            for line in (proc.stdout or "").splitlines():
                value = line.strip()
                if re.match(r"^[A-Za-z]:\\?$", value):
                    mounts.append(value if value.endswith("\\") else f"{value}\\")
        except Exception:
            pass
        return mounts

    # Linux fallbacks
    user = os.environ.get("USER") or os.environ.get("USERNAME") or ""
    home = Path.home()
    roots = [
        Path("/media") / (user or home.name),
        Path("/run/media") / (user or home.name),
        Path("/media"),
        Path("/mnt"),
    ]
    for root in roots:
        if not root.is_dir():
            continue
        try:
            for entry in root.iterdir():
                if entry.name.upper() == "MICROBIT" and entry.exists():
                    mounts.append(str(entry))
        except OSError:
            continue
    # de-dupe preserving order
    seen: set[str] = set()
    unique: list[str] = []
    for item in mounts:
        if item not in seen:
            seen.add(item)
            unique.append(item)
    return unique


def microbit_tool(action: str, script_path: str = "", mount_path: str = "") -> dict[str, Any]:
    """List MICROBIT drives or flash a MicroPython .py script.

    Args:
        action: ``device_list`` or ``flash``.
        script_path: Path to a ``.py`` file (required for flash).
        mount_path: Optional MICROBIT mount (macOS ``/Volumes/MICROBIT``, Windows ``E:\\``).
    """
    action = (action or "").strip().lower()

    if not _uflash_available():
        return tool_error(MANAGED_TOOLS_MISSING_MSG)

    if action == "device_list":
        devices = [{"mountPath": m, "name": "MICROBIT"} for m in _list_microbit_mounts()]
        return tool_result({"devices": devices})

    if action != "flash":
        return tool_error("action must be one of: device_list, flash")

    if not script_path:
        return tool_error("script_path is required for flash")

    path = Path(script_path).expanduser().resolve()
    if path.suffix.lower() != ".py":
        return tool_error("script_path must be a .py file")
    if not path.is_file():
        return tool_error(f"script not found: {path}")

    try:
        source = path.read_text(encoding="utf-8")
    except OSError as exc:
        return tool_error(f"failed to read script: {exc}")

    if not _MICROBIT_IMPORT_RE.search(source):
        return tool_error(
            "script should import microbit (e.g. `from microbit import *`) so the preview "
            "routes to the micro:bit upload panel"
        )

    target = (mount_path or "").strip()
    if not target:
        mounts = _list_microbit_mounts()
        if not mounts:
            return tool_error(
                "No MICROBIT drive detected. Connect the micro:bit with a data cable "
                "(macOS: /Volumes/MICROBIT, Windows: drive labeled MICROBIT) and retry."
            )
        target = mounts[0]

    if not Path(target).exists():
        return tool_error(f"MICROBIT path does not exist: {target}")

    try:
        from uflash import flash
    except Exception as exc:
        return tool_error(f"uflash import failed: {exc}")

    try:
        flash(path_to_python=str(path), paths_to_microbits=[target])
    except Exception as exc:
        return tool_error(f"flash failed: {exc}")

    return tool_result({"success": True, "mountPath": target, "script": str(path)})


def _handle_microbit(args: dict[str, Any], **_kwargs: Any) -> str:
    return microbit_tool(
        action=args.get("action", ""),
        script_path=args.get("script_path", ""),
        mount_path=args.get("mount_path", ""),
    )


MICROBIT_SCHEMA = {
    "name": "microbit",
    "description": "List MICROBIT drives or flash MicroPython .py scripts via managed uflash (Mac / Windows).",
    "parameters": {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["device_list", "flash"],
                "description": "Operation to perform.",
            },
            "script_path": {
                "type": "string",
                "description": "Path to the MicroPython .py file.",
            },
            "mount_path": {
                "type": "string",
                "description": "Optional MICROBIT mount path (e.g. /Volumes/MICROBIT or E:\\\\).",
            },
        },
        "required": ["action"],
    },
}


def check_microbit_requirements() -> bool:
    return _uflash_available()


registry.register(
    name="microbit",
    toolset="terminal",
    schema=MICROBIT_SCHEMA,
    handler=_handle_microbit,
    check_fn=check_microbit_requirements,
    description="Flash MicroPython programs to a BBC micro:bit (Mac / Windows).",
    emoji="🔲",
)
