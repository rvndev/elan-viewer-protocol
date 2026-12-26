# Input, Control & Dynamic Handles

## Touch / Button Press Event (`0x4ee9`)

Every user interaction is sent as a 20-byte TCP frame (`8 B` header + `12 B` payload):

```text
Offset  Size  Type     Field
------  ----  -------  -------------------------------------------
0       2     u16 LE   flags (0x0000)
2       2     u16 LE   opcode (0x4ee9 -> wire bytes e9 4e)
4       4     u32 LE   payload_len (12 -> wire bytes 0c 00 00 00)
8       4     u32 LE   parent_handle (container of the button)
12      4     u32 LE   control_handle (the button itself)
16      4     u32 LE   action (1 = down, 0 = up, 2 = alt/release)
```

A normal tap sends two frames:
1. `action = 1` (press/down)
2. `action = 0` (release/up) — pause **~80–150 ms** between down/up, and wait for the controller's response frames before tapping a different control.

> [!WARNING]
> **Do not send back-to-back taps on different controls without pausing.** On tested firmware (`1.4 Build 527.0`), firing two distinct `0x4ee9` tap pairs synchronously (e.g. selecting a source and immediately tapping mute with zero delay) can restart the viewer daemon (`ECONNREFUSED` for ~25 seconds before automatic recovery).

Afterward, the controller pushes any resulting UI tree replacements (`0x4e92`), text updates (`0x4e95`), bounds/scroll animations (`0x4e96`/`0x4e97` — e.g. sliding the `<ZONE> OFF` / `ALL ZONES OFF` drawer into `x=0`), or fade/state changes (`0x4e98`, e.g. alpha `0xff` over `500 ms`).

## Drag / Swipe Event (`0x4eec`)

Pointer drag/swipe gestures use a 28-byte TCP frame (`8 B` header + `20 B` payload):

```text
Offset  Size  Type     Field
------  ----  -------  -------------------------------------------
0       2     u16 LE   flags (0x0000)
2       2     u16 LE   opcode (0x4eec -> wire bytes ec 4e)
4       4     u32 LE   payload_len (20 -> wire bytes 14 00 00 00)
8       4     u32 LE   parent_handle
12      4     u32 LE   node_handle
16      4     u32 LE   state (1 = active/down, 0 = release/up)
20      4     u32 LE   x coordinate
24      4     u32 LE   y coordinate
```

Observed on the top bar container to swipe/reveal the `Installer Access` screen.

## Optional Asset Fetching (`0x4eeb` → `0x4e9d`)

To retrieve PNG/JPEG artwork for an image or icon handle:

* **Client → Server (`0x4eeb`, `len=4`):** `u32 LE handle`
* **Server → Client (`0x4e9d`):** `u32 LE handle` + `u32 LE asset_type` (`2` = JPEG) + `u32 LE size` + raw JPEG bytes

Headless automation clients should **omit** `0x4eeb` requests entirely to avoid megabytes of unnecessary transfer.

## Text-Input Dialog (`0x4ef0` → `0x4ea4`)

Clicking an editable field (e.g., `Set Player Name`) sends a text-input request and receives the dialog definition referencing the same widget handle:

* **Client → Server (`0x4ef0`, `len=12`):** `u32 LE control_handle` + `u32 LE 0` + `u32 LE 0`
* **Server → Client (`0x4ea4`, `len=208`):** `u32 LE control_handle` + field metadata/title strings and constraints

## Modal Dialog Event (`0x4ea3`)

When a confirmation dialog is triggered (e.g., replacing an active queue), the controller sends `0x4ea3` (`68 B`) with the dialog handle and message string. A client acknowledges/dismisses it with `0x4ea3` (`16 B`): `handle (u32) + 0 (u32) + 1 (u32) + 0x56c (u32)`.

## Dynamic Handle Resolution Pattern

Because every 32-bit object handle is **allocated dynamically per TCP session**, never hardcode handle integers. Instead:

1. Maintain an in-memory map `nodes: Map<number, UiNode>` updated by every `0x4e92` (create/replace) and `0x4e95` (label/icon update) frame.
2. Locate controls semantically:
   * **Zone overview (`Main Menu`):** Find the `scroll_grid` (`0x05`) node; each direct child container represents one zone card containing:
     * zone name label (`0x06`, e.g. `"Zone 1"`, `"Living Room"`)
     * zone tile button (`0x04`)
     * live status label (`0x06`, e.g. `"Off"` or active source/status)
     * two bottom sub-buttons (volume down / volume up)
   * **Active zone screen (`Source`):**
     * Top bar left (`HOME_ICON`, `bg_button` at `x=0, y=0`) returns to `Main Menu`
     * Source tiles (`0x04` buttons with a child `0x06` label and indicator dot) switch sources
     * Bottom bar (`y > 0`, `h ≈ 140` at landscape `2940×1872`) contains `OFF`, `SOURCE`, mute icon, volume down, and volume up
     * Hidden drawer container contains `<ZONE> OFF` and `ALL ZONES OFF`
3. When pressing a button, pass `{ parentHandle: node.parentHandle, controlHandle: node.handle }` directly from the live tree.
