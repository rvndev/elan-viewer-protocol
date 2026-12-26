# ELAN Viewer Protocol

Documentation, Wireshark Lua dissector, and zero-dependency TypeScript/Python reference toolkit for the **Core Brands / ELAN Viewer** remote-UI protocol (**TCP `2198`**, **UDP `444`**).

All wire details were observed via black-box testing of a **SpeakerCraft MRA-664** (`1.4 Build 527.0`). No vendor firmware, dealer software, SDKs, images, or private captures are included; all addresses, identifiers, and labels in docs and tests are synthetic RFC 5737 / placeholder values.

> Independent interoperability project; not affiliated with, endorsed by, or sponsored by Core Brands / Nortek Control / Nice, ELAN, SpeakerCraft, or Niles. All trademarks belong to their respective owners.

## Protocol Overview

- **Transport:** Unencrypted binary TCP on port `2198`, with UDP broadcast discovery on port `444`.
- **Lineage:** Outer framing, UDP discovery style, and session handshake (`CONNECTSERVERHOST\r\n\r\n`, `0x000e`/`0x000f`, `0x001b`/`0x001c`, `0x0010`/`0x0011`) match **Pentair ScreenLogic** — both appear derived from the **HomeLogic** controller platform.
- **UI Engine:** Over the HomeLogic transport, TCP `2198` streams a binary remote-UI layer (`0x4eXX`). The controller pushes a depth-first widget tree (`0x4e92`), text/icon updates (`0x4e95`), layout/animation batches (`0x4e96`–`0x4e9a`, `0x4ea8`), text-input dialogs (`0x4ef0`/`0x4ea4`), and image assets (`0x4e9d`). Clients send touch (`0x4ee9`) and drag (`0x4eec`) events targeting session-scoped 32-bit handles.
- **Startup Payload:** Even with `capabilities = 0` and no `0x4eeb` asset requests, the controller sends roughly 130 KB (36–37 frames) on connect, including an auto-pushed ~70 KB `0x4e9d` startup image. Multiple concurrent viewers are accepted.
- **Hardware Safety:** See [SECURITY.md](SECURITY.md) before sending frames to live hardware — malformed `0x4e20` payloads or unpaced back-to-back `0x4ee9` taps can restart the controller's viewer daemon.

## Compatibility

| Device / Client | Status | Notes |
| --- | --- | --- |
| SpeakerCraft MRA-664 (`1.4 Build 527.0`) | Tested | Discovery (`UDP 444`), handshake, `PING`, UI tree (`0x4e92`/`0x4e95`), touch events (`0x4ee9`) |
| ELAN Mobile App (against MRA-664) | Tested | Interoperates over TCP `2198` |
| Niles MRC-6430 (Auriel) | Untested | Same platform family; likely compatible |
| ELAN g! Controllers | Untested | Same port and lineage; newer firmware may require auth or TLS |
| Pentair ScreenLogic | Handshake only | Shares framing and `0x0e`/`0x1b`/`0x10`, not the `0x4eXX` UI engine |
| SpeakerCraft MZC-66 / MZC-88 | Not supported | Uses legacy RS-232 serial protocol |

## Quick Start

Requires **Node.js `>= 22.18`** (zero runtime dependencies; `typescript` and `@types/node` are dev-only) or **Python `>= 3.9`** for the standalone probe.

```bash
# Install dev dependencies, typecheck, build dist/, and run tests
npm install
npm run typecheck
npm run build
npm test

# Discover controllers on the local subnet (UDP broadcast :444)
npm run cli -- discover --extended

# Handshake and ping (no UI registration)
npm run cli -- ping --host 192.0.2.10

# Inspect startup frames, visible labels, and widget tree (read-only)
npm run cli -- inspect --host 192.0.2.10 --json
npm run cli -- labels --host 192.0.2.10
npm run cli -- tree --host 192.0.2.10

# Resolve a button without sending touch events (drop --dry-run to tap)
npm run cli -- press --host 192.0.2.10 --label "Zone 1" --dry-run
```

Standalone Python stdlib probe (no install or build required):

```bash
python3 tools/probe.py discover
python3 tools/probe.py ping 192.0.2.10
python3 tools/probe.py inspect 192.0.2.10
```

## Repository Layout

```text
docs/
  architecture.md                     # Protocol lineage & layered design
  protocol/
    README.md                         # Specification index
    transport-and-discovery.md        # UDP :444 discovery & TCP :2198 framing
    handshake-and-session.md          # Greeting, challenge, login, viewer registration
    ui-tree-and-opcodes.md            # Observed opcode catalog, 0x4e92 & 0x4e95 formats
    input-and-control.md              # Touch/drag events, asset fetch, dynamic handles
    system-configuration.md           # Observed System Configuration wizard structure
    dissector.md                      # Installing and using the Wireshark dissector
src/
  protocol.ts                         # Framing codec, discovery parser, opcode/layout decoders
  ui-tree.ts                          # Recursive 0x4e92 / 0x4e95 parser & live UI state store
  client.ts                           # Async TCP ViewerClient with paced tap queue
  cli.ts                              # CLI: discover, ping, inspect, labels, tree, press
  index.ts                            # Library exports
tools/
  elan_viewer.lua                     # Wireshark Lua dissector (TCP 2198 & UDP 444)
  probe.py                            # Zero-dependency Python stdlib smoke-test probe
tests/
  client.test.ts                      # Loopback TCP/UDP ViewerClient tests (node:test)
  cli.test.ts                         # Subprocess CLI E2E tests (node:test)
  protocol.test.ts                    # Framing, discovery, layout, and string codec tests
  ui-tree.test.ts                     # Control types, 0x4e95 updates, visibility & reparenting
```

## Documentation

Start with the [Protocol Specification Index](docs/protocol/README.md) or the [Architecture & Lineage Overview](docs/architecture.md). Contributions and sanitized captures from other controller models are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
