#!/usr/bin/env python3
"""Arduino CLI tool — compile and upload .ino sketches via managed arduino-cli."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

from tools.registry import registry, tool_error, tool_result

DEFAULT_FQBN = {
    "uno": "arduino:avr:uno",
    "nano": "arduino:avr:nano:cpu=atmega328",
    "esp32": "esp32:esp32:esp32",
    "esp32s3": "esp32:esp32:esp32s3:UploadSpeed=115200",
}

MANAGED_CLI_MISSING_MSG = (
    "Managed arduino-cli is not installed under $HERMES_HOME/bin. "
    "Do not install via terminal (brew/apt/scoop/official download). "
    "Ask the user to click Install Arduino CLI in the .ino preview pane "
    "or Settings → Developer runtimes, then retry."
)


def _managed_arduino_cli_path() -> Path | None:
    hermes_home = os.environ.get("HERMES_HOME", "").strip()
    if not hermes_home:
        return None

    binary_name = "arduino-cli.exe" if os.name == "nt" else "arduino-cli"
    managed = Path(hermes_home) / "bin" / binary_name
    if managed.is_file():
        return managed
    return None


def _resolve_arduino_cli() -> str | None:
    override = os.environ.get("HERMES_ARDUINO_CLI_PATH", "").strip()
    if override and Path(override).is_file():
        return override

    managed = _managed_arduino_cli_path()
    if managed is not None:
        return str(managed)

    return None


def _arduino_env() -> dict[str, str]:
    env = dict(os.environ)
    hermes_home = os.environ.get("HERMES_HOME", "").strip()
    if hermes_home:
        env["ARDUINO_DIRECTORIES_DATA"] = str(Path(hermes_home) / "arduino-data")
    return env


def _resolve_sketch_dir(sketch_path: Path) -> Path:
    if sketch_path.suffix.lower() != ".ino":
        raise ValueError("sketch_path must point to a .ino file")
    sketch_name = sketch_path.stem
    parent = sketch_path.parent
    if parent.name != sketch_name:
        raise ValueError(
            f"Arduino sketch folder must match the .ino filename ({sketch_name}/{sketch_name}.ino)"
        )
    return parent


def _run_cli(args: list[str], *, cwd: Path | None = None, timeout: int = 300) -> dict[str, Any]:
    binary = _resolve_arduino_cli()
    if not binary:
        return tool_error(MANAGED_CLI_MISSING_MSG)

    proc = subprocess.run(
        [binary, *args],
        cwd=str(cwd) if cwd else None,
        env=_arduino_env(),
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    output = "\n".join(part for part in [proc.stdout.strip(), proc.stderr.strip()] if part)
    return {
        "code": proc.returncode,
        "output": output,
    }


def _handle_arduino(args: dict[str, Any], **_kwargs: Any) -> str:
    return arduino_tool(
        action=args.get("action", ""),
        sketch_path=args.get("sketch_path", ""),
        fqbn=args.get("fqbn", ""),
        port=args.get("port", ""),
        board=args.get("board", ""),
    )


def _ensure_core_for_fqbn(fqbn: str) -> dict[str, Any] | None:
    """Install the board core for ``fqbn`` on demand. Returns an error dict on failure."""
    parts = [part for part in (fqbn or "").split(":") if part]
    if len(parts) < 2:
        return None
    core_id = f"{parts[0]}:{parts[1]}"

    listed = _run_cli(["core", "list", "--format", "json"], timeout=60)
    if listed.get("code") == 0:
        try:
            parsed = json.loads(listed.get("output") or "[]")
            platforms = parsed if isinstance(parsed, list) else parsed.get("platforms", [])
            installed = {
                str(item.get("id") or item.get("ID") or "").strip()
                for item in platforms
                if isinstance(item, dict)
            }
            if core_id in installed:
                return None
        except json.JSONDecodeError:
            pass

    index = _run_cli(["core", "update-index"], timeout=300)
    if index.get("code") != 0:
        return tool_error(index.get("output") or "core update-index failed")

    # ESP32 toolchains are multi-GB; allow a long install window.
    install_timeout = 2700 if core_id == "esp32:esp32" else 600
    installed = _run_cli(["core", "install", core_id], timeout=install_timeout)
    if installed.get("code") != 0:
        return tool_error(installed.get("output") or f"{core_id} install failed")
    return None


def arduino_tool(
    action: str,
    sketch_path: str = "",
    fqbn: str = "",
    port: str = "",
    board: str = "",
) -> dict[str, Any]:
    """Compile or upload Arduino sketches using the managed arduino-cli binary.

    Args:
        action: One of ``board_list``, ``compile``, ``upload``.
        sketch_path: Path to a ``.ino`` file (required for compile/upload).
        fqbn: Fully Qualified Board Name, e.g. ``arduino:avr:uno``.
        port: Serial port for upload, e.g. ``/dev/cu.usbmodem*`` or ``COM3``.
        board: Shortcut ``uno`` / ``nano`` / ``esp32`` / ``esp32s3`` when ``fqbn`` is omitted.
    """
    action = (action or "").strip().lower()
    resolved_fqbn = (fqbn or "").strip() or DEFAULT_FQBN.get((board or "").strip().lower(), "")

    if action == "board_list":
        result = _run_cli(["board", "list", "--format", "json"], timeout=60)
        if result.get("code") != 0:
            return tool_error(result.get("output") or "board list failed")
        try:
            parsed = json.loads(result.get("output") or "[]")
            boards = parsed if isinstance(parsed, list) else parsed.get("detected_ports", [])
            return tool_result({"boards": boards})
        except json.JSONDecodeError as exc:
            return tool_error(f"Failed to parse board list JSON: {exc}")

    if action not in {"compile", "upload"}:
        return tool_error("action must be one of: board_list, compile, upload")

    if not sketch_path:
        return tool_error("sketch_path is required for compile/upload")

    try:
        sketch_dir = _resolve_sketch_dir(Path(sketch_path).expanduser().resolve())
    except ValueError as exc:
        return tool_error(str(exc))

    if not resolved_fqbn:
        return tool_error("fqbn or board is required (uno / nano / esp32 / esp32s3)")

    ensure_error = _ensure_core_for_fqbn(resolved_fqbn)
    if ensure_error is not None:
        return ensure_error

    compile_timeout = 600 if resolved_fqbn.startswith("esp32:") else 300
    compile_result = _run_cli(
        ["compile", "--fqbn", resolved_fqbn, str(sketch_dir)],
        cwd=sketch_dir,
        timeout=compile_timeout,
    )
    if compile_result.get("code") != 0:
        return tool_error(compile_result.get("output") or "compile failed")

    if action == "compile":
        return tool_result({"success": True, "output": compile_result.get("output", "")})

    if not port:
        return tool_error("port is required for upload")

    upload_result = _run_cli(
        ["upload", "-p", port, "--fqbn", resolved_fqbn, str(sketch_dir)],
        cwd=sketch_dir,
        timeout=180,
    )
    if upload_result.get("code") != 0:
        return tool_error(upload_result.get("output") or "upload failed")

    output = "\n".join(
        part
        for part in [compile_result.get("output", ""), upload_result.get("output", "")]
        if part
    )
    return tool_result({"success": True, "output": output})


ARDUINO_SCHEMA = {
    "name": "arduino",
    "description": "Compile or upload Arduino .ino sketches via managed arduino-cli (Uno / Nano / ESP32).",
    "parameters": {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["board_list", "compile", "upload"],
                "description": "Operation to perform.",
            },
            "sketch_path": {
                "type": "string",
                "description": "Path to the .ino sketch file.",
            },
            "fqbn": {
                "type": "string",
                "description": "Fully Qualified Board Name, e.g. arduino:avr:uno or arduino:avr:nano:cpu=atmega328.",
            },
            "port": {
                "type": "string",
                "description": "Serial port for upload.",
            },
            "board": {
                "type": "string",
                "enum": ["uno", "nano", "esp32", "esp32s3"],
                "description": "Shortcut when fqbn is omitted.",
            },
        },
        "required": ["action"],
    },
}


def check_arduino_requirements() -> bool:
    return _resolve_arduino_cli() is not None


registry.register(
    name="arduino",
    toolset="terminal",
    schema=ARDUINO_SCHEMA,
    handler=_handle_arduino,
    check_fn=check_arduino_requirements,
    description="Compile or upload Arduino .ino sketches via arduino-cli (Uno / ESP32).",
    emoji="🔌",
)
