# Protocol Specification Index

Protocol specification for the **Core Brands / ELAN Viewer** protocol (**TCP `2198`**, **UDP `444`**), initially observed on **SpeakerCraft MRA-664 (`1.4 Build 527.0`)**.

1. **[Transport & Discovery](transport-and-discovery.md)** — UDP port `444` discovery packets, TCP port `2198` binary framing, integer endianness, `slString` padding, and batched `count_prefix` semantics.
2. **[Handshake & Session Lifecycle](handshake-and-session.md)** — `CONNECTSERVERHOST\r\n\r\n` greeting, `0x000e`/`0x000f` challenge, `0x001b`/`0x001c` login, `0x0010`/`0x0011` ping, `0x4e20`/`0x4e21` viewer registration, and `0x4e90` ready signal.
3. **[UI Tree & Opcodes](ui-tree-and-opcodes.md)** — Observed opcode catalog, depth-first `0x4e92` widget tree serialization, observed control types (`0x00`–`0x14`), `0x4e95` text/icon updates, layout/state animations, and asset caching.
4. **[Input, Control & Dynamic Handles](input-and-control.md)** — `0x4ee9` touch events, `0x4eec` drag/swipe events, `0x4ef0`/`0x4ea4` text-input dialogs, `0x4eeb` optional asset fetching, `0x4ea3` dialog handling, and safe dynamic handle resolution strategies.
5. **[System Configuration Wizard](system-configuration.md)** — Observed structure of `Configure Chassis`, `Sources`, `Zones`, `User Interfaces`, and `Keypads` (KP7/TP4).
6. **[Wireshark Dissector & Analysis](dissector.md)** — Installing and using `tools/elan_viewer.lua` and `tools/probe.py`.

## Conventions

* All multi-byte integers are **little-endian (`LE`)** unless explicitly noted (IPv4 addresses in UDP discovery replies are in **network byte order**).
* Opcodes are written either as `0xXXXX` (the 16-bit `base_opcode` value in LE) or as the raw 4-byte wire header in hex (e.g., `0000924e` = `flags/count_prefix: 0x0000`, `base_opcode: 0x4e92`).
* Example addresses use **RFC 5737** (`192.0.2.0/24`). Placeholder MACs use `F8:57:2E:XX:XX:XX` (public Core Brands OUI only).
