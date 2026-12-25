# ELAN Viewer Protocol (TCP `2198` / UDP `444`)

Protocol specification, Wireshark Lua dissector, and zero-dependency TypeScript/Python reference toolkit for the **Core Brands / ELAN Viewer** remote-UI protocol used by **SpeakerCraft MRA-664** (observed live on `1.4 Build 527.0`) and related HomeLogic-derived multi-room audio controllers.

> **Disclaimer & Scope**
> This repository documents an interoperability protocol observed during black-box lab testing of user-owned hardware. No proprietary firmware, dealer software, SDKs, images, or private captures are included. All addresses, identifiers, and zone/source labels in documentation and tests are synthetic RFC 5737 / placeholder values.
>
> Independent interoperability project; not affiliated with, endorsed by, or sponsored by Core Brands / Nortek Control / Nice, ELAN, SpeakerCraft, or Niles. All trademarks belong to their respective owners.

## Key Findings

* **Transport:** Unencrypted binary TCP on port **`2198`** (with UDP broadcast discovery on port **`444`**).
* **Lineage:** The outer framing, UDP discovery concept, and authentication handshake (`CONNECTSERVERHOST\r\n\r\n`, `0x000e`/`0x000f`, `0x001b`/`0x001c`, `0x0010`/`0x0011`) match **Pentair ScreenLogic** — both appear derived from the **HomeLogic** controller platform.
* **UI Engine:** TCP `2198` layers a binary **remote-UI engine (`0x4eXX`)** on top of the HomeLogic transport. The controller pushes a depth-first tree of widgets (`0x4e92`), ASCII/UTF-16LE labels (`0x4e95`), layout/animation batches (`0x4e96`–`0x4e9a`, `0x4ea8`), text-input dialogs (`0x4ef0`/`0x4ea4`), and optional cached image assets (`0x4e9d`). Clients send back touch (`0x4ee9`) and drag (`0x4eec`) events referencing session-scoped 32-bit object handles.
* **Cold-Start Burst:** Even with `capabilities = 0` (the default in `ViewerClient` and `tools/probe.py`) and no `0x4eeb` requests, the controller automatically pushes one `~70 KB` `0x4e9d` startup image plus `23` `0x4e8e` inline PNG resources (**`130,852 B` / 36 frames in `~9 ms`** on a LAN). With the mobile app's `capabilities = 0x1f7fecff`, it sends **`127,720–133,264 B` / 37 frames** (`13` `0x4e8e` + `10` `0x4ec7` bundles + `1` `0x4ecd` table). Multiple concurrent viewers are accepted.
* **Scope Note:** All wire details below were observed on a **SpeakerCraft MRA-664 (`1.4 Build 527.0`)** unless explicitly marked otherwise. See [SECURITY.md](SECURITY.md) before sending frames to live hardware.

## Compatibility Matrix

| Device / Client | Status | Notes |
| :--- | :--- | :--- |
| **SpeakerCraft MRA-664** (`1.4 Build 527.0`) | **Verified live** | Discovery (`UDP :444`), session handshake, `PING`, UI tree (`*4e92`/`*4e95`), touch events (`0x4ee9`) |
| **ELAN Mobile App** (connecting to MRA-664) | **Verified live** | Interoperates directly over TCP `2198` (confirms shared ELAN Viewer protocol) |
| **Niles MRC-6430 (Auriel)** | Likely compatible (untested) | Same Core Brands / HomeLogic-derived platform family |
| **ELAN g! Controllers** (TCP `2198`) | Likely compatible (untested) | Same Viewer port & HomeLogic lineage; newer firmware may require auth/TLS |
| **Pentair ScreenLogic** | Handshake lineage only | Shares `CONNECTSERVERHOST` + `0x0e`/`0x1b`/`0x10` framing, not `0x4eXX` UI |
| **SpeakerCraft MZC-66 / MZC-88** | Not supported | Uses legacy RS-232 serial protocol |

## Repository Layout

```text
docs/
  architecture.md                     # Protocol lineage & layered design
  protocol/
    README.md                         # Specification index
    transport-and-discovery.md        # UDP :444 beacons & TCP :2198 framing
    handshake-and-session.md          # CONNECTSERVERHOST, challenge, login, viewer registration
    ui-tree-and-opcodes.md            # Observed opcode map, *924e node formats, *954e text/icons
    input-and-control.md              # Touch events, asset caching, dynamic handle resolution
    system-configuration.md           # System Configuration wizard (Chassis/Sources/Zones/Keypads)
    dissector.md                      # Using the Wireshark Lua dissector & CLI
src/
  protocol.ts                         # Framing codec, discovery parser, opcode & layout decoders
  ui-tree.ts                          # Recursive *924e / *954e parser & live UI state store
  client.ts                           # Async TCP ViewerClient
  cli.ts                              # CLI: discover, ping, inspect, tree, labels, press
  index.ts                            # Library exports
tools/
  elan_viewer.lua                     # Wireshark Lua dissector (TCP 2198 & UDP 444)
  probe.py                            # Zero-dependency Python stdlib probe
tests/
  client.test.ts                      # Loopback mock ViewerClient tests (node:test)
  cli.test.ts                         # Subprocess CLI E2E tests against loopback mocks (node:test)
  protocol.test.ts                    # Framing, discovery, layout, and string codec tests (node:test)
  ui-tree.test.ts                     # *924e node types, *954e updates, visibility & reparenting (node:test)
```

## Quick Start

Requires **Node.js `>= 22.18`** (zero runtime dependencies; devDependencies are only `typescript` and `@types/node`). Python `3.9+` runs `tools/probe.py`.

```bash
# Install dev dependencies (typescript, @types/node)
npm install

# Typecheck (src + tests) & compile dist/*.js + dist/*.d.ts
npm run typecheck
npm run build

# Run unit tests (node:test)
npm test

# Discover controllers on the local subnet (UDP broadcast :444)
npm run cli -- discover --extended

# Verify handshake & ping (no UI registration)
npm run cli -- ping --host 192.0.2.10

# Inspect live UI tree & labels (read-only, caps=0, omits 0x4eeb requests)
npm run cli -- inspect --host 192.0.2.10 --json
npm run cli -- labels --host 192.0.2.10
npm run cli -- tree --host 192.0.2.10

# Safe dry-run tap (or omit --dry-run to send paced DOWN/UP)
npm run cli -- press --host 192.0.2.10 --label "Zone 1" --dry-run
```

Using the Python stdlib probe:

```bash
python3 tools/probe.py discover
python3 tools/probe.py ping 192.0.2.10
python3 tools/probe.py inspect 192.0.2.10
```

## Documentation

Start at the [Protocol Specification Index](docs/protocol/README.md) or read the [Architecture & Lineage Overview](docs/architecture.md).

## License

[MIT](LICENSE)
