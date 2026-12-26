# Transport & Discovery

## UDP Broadcast Discovery (Port `444`)

Controllers listen on **UDP port `444`** for LAN broadcast discovery (`255.255.255.255:444`). Unlike Pentair ScreenLogic (which uses UDP port `1444` and magic `27719`), the ELAN/SpeakerCraft Viewer family uses port `444` and accepts **two distinct 8-byte little-endian query packets**:

| Query | Wire Hex | Reply Header | Reply Size | Purpose |
| :--- | :--- | :--- | ---: | :--- |
| Viewer query (`0x00000001`) | `01000000 00000000` | `02000000` | `40` B | Standard client discovery (includes TCP port) |
| Extended query (`0x00004847`, `"GH"`) | `47480000 00000000` | `48480000` (`"HH"`) | `180` B | Extended / inter-controller reply (includes MAC string) |

*(Sending ScreenLogic's `27719` magic on port `444` produces no reply.)*

### 40-Byte Viewer Discovery Reply (`0x00000002`)

```text
Offset  Size  Type      Field
------  ----  --------  ------------------------------------------
0       4     u32 LE    Magic / reply type (0x00000002)
4       4     IPv4      Controller IPv4 address (network byte order)
8       2     u16 LE    Viewer TCP port (typically 2198 = 0x0896)
10      2     u16 LE    Flags (observed: 0x4001)
12      28    char[]    NUL-terminated ASCII controller name
                        e.g. "MRA664 F8-57-2E-XX-XX-XX"
```

### 180-Byte Extended Discovery Reply (`0x00004848`, `"HH"`)

```text
Offset  Size  Type      Field
------  ----  --------  ------------------------------------------
0       4     u32 LE    Magic / reply type (0x00004848 / "HH\0\0")
4       4     IPv4      Controller IPv4 address (network byte order)
8       4     u32 LE    Flags / metadata (observed: 0x40082000)
12      28    char[]    NUL-terminated ASCII controller name
40      140   char[]    NUL-terminated ASCII MAC string (no colons)
                        e.g. "F8572EXXXXXX", zero-padded
```

---

## TCP Framing (Port `2198`)

All communication over TCP port `2198` is **unencrypted**. Attempting a TLS `ClientHello` causes an immediate `RST`.

After the single 21-byte ASCII greeting (`CONNECTSERVERHOST\r\n\r\n`), **every** frame in both directions shares an **8-byte header**:

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|     flags / count_prefix (LE) |        base_opcode (LE)       |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       payload_len (u32 LE)                    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                     payload (payload_len bytes)               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

* **Bytes `0..1` (`u16 LE`):**
  * During the HomeLogic handshake (`0x000e`–`0x001c`, `0x0010`–`0x0011`, `0x4e20`–`0x4e21`): **sequence / step ID** (e.g. `1`, `2`, `3`).
  * During batched UI updates (`0x4e92`, `0x4e93`, `0x4e95`, `0x4e97`, `0x4e98`, `0x4ea8`): **`count_prefix`**, where `item_count = count_prefix + 1`.
  * For single unbatched UI messages: `0x0000`.
* **Bytes `2..3` (`u16 LE`):** `base_opcode` (e.g. `0x4e92` appears on the wire as `92 4e`).
* **Bytes `4..7` (`u32 LE`):** Exact byte length of `payload` (may be `0`).

## String Encodings

### HomeLogic `slString` (used in `LOGIN 0x001b`)

```text
u32 LE byte_length + ASCII/UTF-8 bytes + 0..3 zero padding bytes (4-byte aligned)
```

For example, `"lab-probe/1.0"` (13 bytes) encodes as `0d000000` + 13 ASCII bytes + `000000` (16 bytes total payload body).

### UI Label String (used in `0x4e92` type `0x06` and `0x4e95`)

```text
u32 LE raw_len + raw_bytes + 0..3 zero padding bytes (4-byte aligned)
```

* Bit 31 (`0x80000000`) selects encoding:
  * `0`: ASCII / UTF-8
  * `1`: UTF-16LE
* Byte length of the string payload is `raw_len & 0x7fffffff`.
