---
name: microbit-micropython
description: Flash MicroPython scripts to a BBC micro:bit.
---

# micro:bit MicroPython

Write MicroPython (`.py`) for the BBC micro:bit and flash it with the managed
`uflash` stack. Prefer the `microbit` tool over raw shell commands.

## Prerequisites

- Managed tools must already be installed via the desktop UI.
- **Do not** `pip install uflash`, `brew`, `apt`, or `mpremote` yourself.
- If tools are missing, ask the user to click **Install micro:bit tools** in the
  `.py` preview pane or **Settings → Developer components**.

## Script shape

```python
from microbit import *

display.show("Hi")
```

Keep programs as a single `.py` file for the first version.

## Platforms

| OS | MICROBIT drive |
|----|----------------|
| macOS | `/Volumes/MICROBIT` |
| Windows | Drive letter with volume label `MICROBIT` (e.g. `E:\`) |

Use a **data** USB cable. Charging-only cables will not show the drive.

## Tool actions

- `device_list` — list detected MICROBIT mounts
- `flash` — flash `script_path` (optional `mount_path`)

Serial monitor (`print` / REPL) is in the **desktop preview pane**, not this tool.
Default baud is **115200**.

## Local Python note

The host Python **cannot** import `microbit`. Do not tell the student to click
the normal “Run” button for board programs — use **Upload to board**.
