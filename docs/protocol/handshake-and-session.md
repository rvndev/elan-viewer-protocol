# Handshake & Session Lifecycle

Every TCP session on port `2198` follows a strict 4-step initialization sequence derived from the HomeLogic / ScreenLogic protocol, followed by the ELAN `0x4eXX` remote-UI stream.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Controller (:2198)
  C->>S: "CONNECTSERVERHOST\r\n\r\n" (21 bytes)
  C->>S: CHALLENGE_QUERY (seq=1, op=0x000e, len=0)
  S-->>C: CHALLENGE_ANSWER (seq=1, op=0x000f, len=4, 0x00000000)
  C->>S: LOGIN (seq=2, op=0x001b, schema+connType+clientStr+16B+procId)
  S-->>C: LOGIN_ANSWER (seq=2, op=0x001c, len=20, 0x00000001+16B zero)
  opt Keepalive (any time after login)
    C->>S: PING (seq=n, op=0x0010, len=0)
    S-->>C: PONG (seq=n, op=0x0011, len=0)
  end
  C->>S: VIEWER_REGISTER (seq=3, op=0x4e20, 60B struct [+ optional ext])
  S-->>C: VIEWER_ACK (seq=3, op=0x4e21, len=8, token+1)
  S-->>C: Theme / font / asset cache / initial UI tree (0x4e8e, 0x4e91, 0x4e92, 0x4e95...)
  S-->>C: READY (op=0x4e90, len=0)
```

## Step 1: ASCII Greeting

Immediately after the TCP three-way handshake, send the exact 21-byte literal:

```text
CONNECTSERVERHOST\r\n\r\n
```

Hex: `434f4e4e454354534552564552484f53540d0a0d0a`

## Step 2: Challenge (`0x000e` → `0x000f`)

* **Client → Server:** `seq=1, op=0x000e, len=0` (`01000e00 00000000`)
* **Server → Client:** `seq=1, op=0x000f, len=4, payload=0x00000000`

## Step 3: Login (`0x001b` → `0x001c`)

* **Client → Server:** `seq=2, op=0x001b`
  ```text
  u32 LE   schema_version   (observed working: 1105 / 0x0451)
  u32 LE   connection_type  (0 = local)
  slStr    client_name      (any ASCII string, e.g. "lab-probe/1.0")
  16 B     password_digest  (16 zero bytes accepted when no password is set)
  u32 LE   process_id       (e.g. 2)
  ```
* **Server → Client:** `seq=2, op=0x001c, len=20`
  * First `u32 LE`: status/flags (observed: `0x00000001` = accepted)
  * Remaining 16 bytes: zero padding

No device-specific serial, pairing token, or secret is required for standard local viewer access.

## Step 4: Viewer Registration (`0x4e20` → `0x4e21`)

> [!WARNING]
> **Do not send an empty (`len=0`) `0x4e20` payload.** On tested firmware (`1.4 Build 527.0`), sending `0x4e20` with `len=0` causes the controller's viewer daemon to restart (TCP `2198` briefly returns `ECONNREFUSED` for ~25 seconds before recovering automatically). Always send at least the 60-byte (`15 × u32 LE`) viewport structure below.

### Minimal 60-Byte `VIEWER_REGISTER` (`0x4e20`) Payload

All fields are `u32 LE`:

| Index | Offset | Example Value | Meaning |
| ---: | ---: | :--- | :--- |
| `0` | `0` | `0` | Reserved |
| `1` | `4` | `0x1f7fecff` | Client capability bitmask (see note below) |
| `2` | `8` | `1280` | Landscape width (px) |
| `3` | `12` | `720` | Landscape height (px) |
| `4` | `16` | `720` | Portrait width (px) |
| `5` | `20` | `1280` | Portrait height (px) |
| `6` | `24` | `0` | Reserved |
| `7` | `28` | `0` | Reserved |
| `8` | `32` | `160` | Horizontal DPI / scale hint |
| `9` | `36` | `160` | Vertical DPI / scale hint |
| `10` | `40` | `0` | Reserved |
| `11` | `44` | `0` | Reserved |
| `12` | `48` | `0x03fe` | Feature/format flags (`0` also accepted) |
| `13` | `52` | `0` | Reserved |
| `14` | `56` | `0` | Reserved (official mobile app may append RTSP `:1554/streamid=0` stream descriptors) |

#### Observed Effects of `capabilities` and Viewport Dimensions

Measured live over three cold-start connects (omitting `0x4eeb` requests):

| Parameter | `caps = 0`, `1280×720` (`dpi 160`) | `caps = 0x1f7fecff`, `1280×720` (`dpi 160`) | `caps = 0x1f7fecff`, `2940×1872` (`dpi 270`) |
| :--- | ---: | ---: | ---: |
| Total frames | `36` | `37` | `37` |
| Wire bytes (`+8`/frame) | `130,852 B` | `127,720 B` | `133,264 B` |
| Elapsed to `0x4e90` | `8.6 ms` | `9.0 ms` | `58.7 ms` |
| `0x4e8e` | `23` (`216–8,376 B`, inline PNGs) | `13` (`44–360 B`) | `13` (`44–1,168 B`) |
| `0x4ec7` | absent | `10` (`3,652–8,392 B`, type `5` PNG bundles) | `10` (`3,652–8,392 B`, identical lengths) |
| `0x4ecd` | absent | `1` (`560 B`) | `1` (`1,700 B`, DPI-scaled) |
| `0x4e9d` (auto-pushed) | `1` (`69,840 B`) | `1` (`69,856 B`) | `1` (`69,856 B`) |
| `0x4ebc` (UTF-16LE) | `1` (`88 B`) | `1` (`108 B`) | `1` (`108 B`) |

* **Dynamic viewport scaling:** Changing indices `2..5` directly changes the root window dimensions echoed in `0x4e91`, the DPI-scaled `0x4ecd` table (`560 B` → `1,700 B`), the `44 B` `0x4e8e` icon dimensions (`9×9` → `19×19`), and `0x4ec1` (`u32[0]=256, u32[1]=2` → `u32[0]=588, u32[1]=5`).
* **`0x4ecd` ↔ `0x4e8e` cross-reference:** The leading `u32` of `0x4ecd` (`0x7a` at `1280×720`, `0x24` at `2940×1872`) matches the `font_ref` field inside the `44 B` `0x4e8e` style entries.
* **No RTSP needed:** A headless client does not need to append any `:1554/streamid=0` strings.

### Server Registration Response

* **`0x4e21` (`len=8`):** `u32 LE session_token` (changes per session) + `u32 LE 1`.
* **`0x4e94` (`len=4`):** `u32 LE 0`.
* **`0x4e91` (`len=37`):** Root window creation (echoes landscape/portrait dimensions).
* **`0x4e90` (`len=0`):** Session ready marker.

## Concurrency & Keepalive

* The controller accepts **multiple simultaneous viewer connections** without disconnecting existing clients.
* `PING` (`0x0010`, `len=0`) returns `PONG` (`0x0011`, `len=0`) immediately and can be sent safely at any time after `LOGIN`.
* Without requesting optional `0x4eeb` assets, a full cold-start burst is **~128–133 KB** (`36–37` frames, including one auto-pushed `~70 KB` `0x4e9d` startup image) and completes in **~9–59 ms** on a LAN.
