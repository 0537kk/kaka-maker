---
name: arduino-cli
description: Compile/upload Uno Nano ESP32 via managed arduino-cli.
---

# Arduino CLI

Use only the managed `arduino-cli` under `$HERMES_HOME/bin` (desktop default: `~/.vibe-coding/bin`). Board cores live in `$HERMES_HOME/arduino-data`.

## Prerequisites

- Managed CLI must already be installed. **Do not** install via `brew`, `apt`, `scoop`, official downloads, or `terminal` `core install` commands.
- If CLI is missing, ask the user to click **Install Arduino CLI** in the `.ino` preview pane or **Settings → Developer runtimes**, then retry.

## Sketch layout

Arduino requires the folder name to match the `.ino` filename:

```
Blink/
  Blink.ino
```

## Board shortcuts

| board | FQBN | Notes |
|-------|------|-------|
| uno | `arduino:avr:uno` | Shares AVR core with Nano; installed with managed Arduino CLI (OSS mirror) |
| nano | `arduino:avr:nano:cpu=atmega328` | Arduino Nano; same AVR OSS package as Uno |
| esp32 | `esp32:esp32:esp32` | Large (~1.5GB download, ~5–6GB on disk). Installed on first compile/upload |
| esp32s3 | `esp32:esp32:esp32s3:UploadSpeed=115200` | Same ESP32 core; use when chip is ESP32-S3 (slower upload is more reliable) |

Do **not** run `core install` yourself via terminal — the `arduino` tool and desktop upload path install missing cores on demand.

## Commands

List connected boards:

```bash
$HERMES_HOME/bin/arduino-cli board list
```

Compile:

```bash
$HERMES_HOME/bin/arduino-cli compile --fqbn arduino:avr:nano:cpu=atmega328 /path/to/Blink
```

Upload:

```bash
$HERMES_HOME/bin/arduino-cli upload -p /dev/cu.usbserial-110 --fqbn arduino:avr:nano:cpu=atmega328 /path/to/Blink
```

## Agent tool

Prefer the `arduino` tool with `action` = `board_list`, `compile`, or `upload`.

Data directory: `$HERMES_HOME/arduino-data` (`ARDUINO_DIRECTORIES_DATA`).
