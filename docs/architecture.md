# Architecture & Protocol Lineage

## Historical Lineage

```mermaid
flowchart TD
  HL["HomeLogic Platform (2000s)"]
  SL["Pentair ScreenLogic (Pool Automation)\nUDP :1444 · TCP :80\nCONNECTSERVERHOST + 0x0e/0x1b/0x10"]
  EG["Core Brands / ELAN g! Viewer\nUDP :444 · TCP :2198\nCONNECTSERVERHOST + 0x0e/0x1b/0x10"]
  SC["SpeakerCraft MRA-664\n0x4eXX Remote-UI Engine"]
  NI["Niles MRC-6430 (Auriel)\nShared Platform Family"]
  EL["ELAN g! Controllers\nViewer Protocol"]

  HL --> SL
  HL --> EG
  EG --> SC
  EG --> NI
  EG --> EL
```

HomeLogic originally built the binary TCP framing, UDP discovery, and challenge/login handshake that became both **Pentair ScreenLogic** (widely documented by the open-source `screenlogicpy` and `node-screenlogic` projects) and the **Core Brands / ELAN g! Viewer** protocol used across ELAN, SpeakerCraft, and Niles hardware.

## Layered Protocol Stack

```text
+------------------------------------------------------------+
|  Layer 3: Application Semantics (dynamic UI state)         |
|    Zones, sources, volume, mute, power labels, media views |
+------------------------------------------------------------+
|  Layer 2: Remote-UI Engine (0x4eXX opcodes)                |
|    0x4e92 widget tree · 0x4e95 text/icon updates           |
|    0x4e96/0x4e97 bounds · 0x4e98 state · 0x4ee9 taps       |
|    0x4ec7/0x4eeb/0x4e9d asset bundles & optional fetch     |
+------------------------------------------------------------+
|  Layer 1: HomeLogic Framing & Session                      |
|    CONNECTSERVERHOST\r\n\r\n                               |
|    u16 flags/count_prefix (LE) + u16 opcode (LE)           |
|    + u32 payload_len (LE) + payload                        |
|    0x0e/0x0f challenge · 0x1b/0x1c login · 0x10/0x11 ping  |
+------------------------------------------------------------+
|  Layer 0: Transport & Discovery                            |
|    TCP :2198 (unencrypted) · UDP :444 (LAN broadcast)      |
+------------------------------------------------------------+
```

## Contrast with Legacy RS-232 Protocols

Earlier multi-room amplifiers such as the SpeakerCraft **MZC-66 / MZC-88** exposed a fixed command-response serial protocol (explicit zone power, source, and volume opcodes over RS-232).

By contrast, the **MRA-664** does **not** expose an external RS-232 control port or a static REST/ASCII API on the network. Instead, the controller itself owns the UI state machine and renders an abstract widget tree to every connected viewer:

* **Advantages:** A single viewer implementation works across arbitrary zone counts, source lists, and localization (UTF-16LE labels) without firmware-specific command tables.
* **Trade-offs:** Object handles are **session-scoped 32-bit values**. Automation clients must resolve target controls dynamically from the live `0x4e92` / `0x4e95` tree rather than hardcoding static handle integers.

## Observed Embedded Network Footprint

On a typical controller chassis (Core Brands OUI `F8:57:2E`), the following TCP/UDP endpoints may be present:

| Port | Proto | Role |
| ---: | :---: | :--- |
| `444` | UDP | LAN broadcast discovery (`0x00000001` viewer query, `0x00004847` extended query) |
| `2198` | TCP | Primary Viewer protocol (unencrypted binary framing) |
| `2199` | TCP | SSH service/maintenance daemon (credential-protected; unused by viewers) |
| `8192` | TCP | Secondary internal control socket (unused by mobile Viewer client) |
| `49152` | TCP | UPnP HTTP server (`libupnp`, media-server support) |
