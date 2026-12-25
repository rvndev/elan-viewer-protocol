# UI Tree & Opcodes

## Observed Opcode Catalog

### HomeLogic / Session Layer

| Opcode (LE) | Wire Hex (`flags=0`) | Dir | Payload | Description |
| :--- | :--- | :---: | :--- | :--- |
| `0x000e` | `01000e00` | C→S | `0 B` | `CHALLENGE_QUERY` |
| `0x000f` | `01000f00` | S→C | `4 B` | `CHALLENGE_ANSWER` (`u32` = `0`) |
| `0x0010` | `XX001000` | C→S | `0 B` | `PING` |
| `0x0011` | `XX001100` | S→C | `0 B` | `PONG` (also sent unsolicited as idle heartbeat) |
| `0x001b` | `02001b00` | C→S | variable | `LOGIN` |
| `0x001c` | `02001c00` | S→C | `20 B` | `LOGIN_ANSWER` (`u32 status + 16 B`) |

### Remote-UI Engine (`0x4eXX`)

| Base Opcode | Dir | Batched (`count_prefix`) | Payload / Purpose |
| :--- | :---: | :---: | :--- |
| `0x4e20` | C→S | No | `VIEWER_REGISTER` (60 B minimal struct; never send empty!) |
| `0x4e21` | S→C | No | `VIEWER_ACK` (`u32 session_token + u32 1`) |
| `0x4e8e` | S→C | No | Style/palette (`44 B` when `caps=0x1f7fecff`) or inline PNG resource (`216–8,376 B` when `caps=0`) |
| `0x4e90` | S→C | No | `UI_READY` (`0 B`) |
| `0x4e91` | S→C | No | Root window init (`37 B`: handle, type `3`, landscape/portrait sizes) |
| `0x4e92` | S→C | **Yes** | Depth-first UI widget tree creation (see below) |
| `0x4e93` | S→C | **Yes** | Attach / reparent child (`u32 parent_h, u32 child_h` per entry) |
| `0x4e94` | S→C | No | Session state / reset (`4 B`, `u32` = `0`) |
| `0x4e95` | S→C | **Yes** | Text label or icon sprite update (see below) |
| `0x4e96` | S→C | No | Absolute/live bounds update (`20 B`: `handle, x, y, w, h` `i32 LE`; `-1` = unchanged) |
| `0x4e97` | S→C | **Yes** | Batched bounds/scroll updates (`20 B` each: `handle, x, y, w, h` `i32 LE`; `-1` = unchanged) |
| `0x4e98` | S→C | **Yes** | Fade / visibility / state (`16 B` each: `handle, mode, value, duration_ms` `u32 LE`) |
| `0x4e99` | S→C | No | Batched layout/animation updates (`12 B` header + `item_count × 40 B` entries) |
| `0x4e9a` | S→C | No | Batched child layout/visibility updates (`12 B` header + `item_count × 40 B` entries) |
| `0x4e9c` | S→C | No | Container commit / scroll reset (`4 B`: `u32 handle`) |
| `0x4e9d` | S→C | No | Asset body response (`<handle: u32, asset_type: u32, size: u32>` + JPEG payload; `asset_type=2`) |
| `0x4ea3` | C↔S | No | Modal dialog prompt (`S→C 68 B`) & acknowledge (`C→S 16 B`) |
| `0x4ea4` | S→C | No | Text-input / edit-field dialog response (`208 B`, matches `0x4ef0` handle; e.g. `Set Player Name`) |
| `0x4ea5` | S→C | No | Empty marker (`0 B`) |
| `0x4ea8` | S→C | **Yes** | Batched sizing/flags (`20 B` each: `handle, 0, flags, w, h`) |
| `0x4ebc` | S→C | No | Controller display name (UTF-16LE) & default font name |
| `0x4ec1` | S→C | No | Layout/scale metrics (`28 B`: `u32` width scale `256`/`588`, `u32` factor `2`/`5`, constants `0x20000, 32, 30, 22, 21`) |
| `0x4ec2` | S→C | No | Configuration metrics (`12 B`: `0, 50, 0x3000`) |
| `0x4ec6` | S→C | No | Asset cache MD5 probe (`28 B`: `u32 res_id, 0, 5, 16 B MD5`; absent in headless/cold-start tests) |
| `0x4ec7` | S→C | No | Cached/inline PNG asset bundle (`3.6–8.4 KB`, `10` frames, `res_id` from `0x08000000`, `type=5`; sent when `caps=0x1f7fecff`) |
| `0x4ec8` | S→C | No | Timer / progress update (`12 B`: `handle, 0, u16, u16`) |
| `0x4ecd` | S→C | No | Viewport/DPI-scaled font/theme table (`560 B` at `1280×720`, `1,700 B` at `2940×1872`; skipped when `caps=0`) |
| `0x4ecf` | S→C | No | Empty marker (`0 B`) |
| `0x4ee9` | C→S | No | Touch / button event (`12 B`: `parent_h, ctrl_h, action`) |
| `0x4eeb` | C→S | No | Optional asset fetch request (`4 B`: `u32 handle`) |
| `0x4eec` | C→S | No | Drag / swipe event (`20 B`: `parent_h, node_h, state, x, y`) |
| `0x4ef0` | C→S | No | Text-input / edit-field request (`12 B`: `control_h, 0, 0`) |

---

## `*924e` UI Tree Format

A `0x4e92` frame starts with a 4-byte `parent_handle (u32 LE)` followed by `count_prefix + 1` depth-first serialized widget trees.

### Common Node Header (`28` Bytes)

```text
Offset  Size  Type       Field
------  ----  ---------  ---------------------------------------
0       4     u32 LE     handle (session-scoped object ID)
4       1     u8         ctrl_type (see table below)
5       1     u8         child_count (number of nested children)
6       2     u16 LE     flags (e.g. 0x0ff0, 0x2ff0, 0x4ff0)
8       8     4×i16 LE   landscape_rect (x, y, w, h)
16      8     4×i16 LE   portrait_rect  (x, y, w, h)
24      2     u16 LE     z (stacking / order hint)
26      2     u16 LE     pflag (padding / layout flag)
```

Immediately following the 28-byte header:
  1. If **`flags & 0x0004`** is set, **8 extra header extension bytes** follow immediately (observed on `0x00` containers with `flags = 0x0004` and `0x0ff4`).
2. Next is the type-specific payload (table below).
3. Immediately after that are `child_count` recursively serialized child nodes.

### Observed Control Types (`ctrl_type`)

| Value | Name | Type-Specific Payload |
| :---: | :--- | :--- |
| `0x00` | `container` | `0 B` |
| `0x01` | `fill` | `7 B` (`RGB1 (3 B) + RGB2 (3 B) + style (1 B)`; observed style `0x00`, `0x08`, `0x0e`) |
| `0x02` | `image` | `4 B` (`u32 LE icon_id`) |
| `0x03` | `slot` | `5 B` (all `72/72` observed as `00 00 00 00 00`) |
| `0x04` | `button` | `3 × u32 LE` icon IDs if `(flags & 0x6000) != 0`, else `6 × u32 LE` icon IDs |
| `0x05` | `scroll_grid` | `48 B` (`<12I`: `land_w, land_h, port_w, port_h` + `2 × 16 B` scrollbar specs: `argb`, width `37`/`57`/`0`, `0x00002525`, size/pad) |
| `0x06` | `label` | `u32 LE raw_len` + 4-byte-aligned string bytes (bit 31 = UTF-16LE) + `7 B` style |
| `0x08` | `bg_button` | `36 B` (`12 × RGB` state color triplets; only `2` unique payloads across `198` nodes) |
| `0x09` | `queue_panel` | `9 B` (observed wrapping `0x03` slot in Media/Play Queue overlay) |
| `0x0a` | `scroll` | `4 B` (`2 × u16 LE` scroll offsets) |
| `0x0c` | `icon_trio` | `12 B` (`3 × u32 LE` icon IDs) |
| `0x0d` | `wrapper` | `0 B` (observed wrapping `0x02` image) |
| `0x0f` | `marker` | `0 B` (observed in modal toggle lists & Media overlay) |
| `0x14` | `gradient` | `25 B` (`6 × RGBA` stops + `1 B` direction/style, e.g. `0x01`, `0x4b`) |

---

## `*954e` Text Label & Icon Update Format

Each `0x4e95` frame holds `count_prefix + 1` sequential records targeting existing widget handles:

1. **Text Label Update:**
   * `u32 LE handle`
   * `u32 LE raw_len` (bit 31 = `1` for UTF-16LE, `0` for ASCII/UTF-8)
   * `bytes` (`raw_len & 0x7fffffff` bytes, padded to 4-byte boundary)
   * `7 B` style/tail
2. **Icon Sprite Update** (observed as 28 B single record):
   * `u32 LE handle`
   * `6 × u32 LE resource_ids`
3. **Empty Clear / Reset Record** (observed as 12 B single record, no 7-byte style tail):
   * `u32 LE handle`
   * `u32 LE 0` (`raw_len`)
   * `u32 LE 0` (pad/reserved)

---

## 7-Byte `label` (`0x06`) Style Tail

Both `*924e` `label` nodes and `*954e` text updates terminate with a 7-byte style descriptor:

```text
Offset  Size  Type   Field
------  ----  -----  --------------------------------------------------
0       3     3×u8   RGB foreground color (e.g. #2a2a2a, #000000, #ffffff)
3       1     u8     font_size (px scale hint; observed 57, 71, 77, 83, 157)
4       1     u8     style_byte (alignment/weight; observed 0x11, 0x12)
5       1     u8     effect_flag (observed 0x00, 0x01)
6       1     u8     effect_param (observed 0x00, 0x02)
```

All 17 distinct tails observed across a full 8.5 MB capture (`47` `*4e92` frames, `4,669` nodes, `746` labels — `656` ASCII, `90` UTF-16LE — `0` errors, `0` leftover bytes):

| Hex | RGB | `font_size` | `style` | `effect` | Count |
| :--- | :---: | :---: | :---: | :---: | ---: |
| `2a2a2a 47 12 01 02` | `#2a2a2a` | `71` | `0x12` | `01 02` | 141 |
| `000000 53 11 00 00` | `#000000` | `83` | `0x11` | `00 00` | 137 |
| `000000 53 03 00 00` | `#000000` | `83` | `0x03` | `00 00` | 93 |
| `000000 3b 11 00 00` | `#000000` | `59` | `0x11` | `00 00` | 82 |
| `2a2a2a 47 11 01 02` | `#2a2a2a` | `71` | `0x11` | `01 02` | 77 |
| `2a2a2a 47 12 00 00` | `#2a2a2a` | `71` | `0x12` | `00 00` | 66 |
| `2a2a2a 47 11 00 00` | `#2a2a2a` | `71` | `0x11` | `00 00` | 36 |
| `000000 53 12 00 00` | `#000000` | `83` | `0x12` | `00 00` | 34 |
| `000000 47 12 00 00` | `#000000` | `71` | `0x12` | `00 00` | 24 |
| `000000 53 12 01 02` | `#000000` | `83` | `0x12` | `01 02` | 24 |
| `2a2a2a 4d 12 01 02` | `#2a2a2a` | `77` | `0x12` | `01 02` | 21 |
| `2a2a2a 53 11 01 02` | `#2a2a2a` | `83` | `0x11` | `01 02` | 3 |
| `ffffff 9d 12 00 00` | `#ffffff` | `157` | `0x12` | `00 00` | 3 |
| `000000 53 12 00 01` | `#000000` | `83` | `0x12` | `00 01` | 2 |
| `000000 39 12 00 00` | `#000000` | `57` | `0x12` | `00 00` | 1 |
| `ffffff 53 12 01 04` | `#ffffff` | `83` | `0x12` | `01 04` | 1 |
| `000000 97 11 00 00` | `#000000` | `151` | `0x11` | `00 00` | 1 |

---

## Layout, Bounds, and Animation Frames

### `0x4e93` `ATTACH_CHILD` (batched via `count_prefix`)

Each entry is `8 B`: `parent_handle (u32 LE)` + `child_handle (u32 LE)`. A `parent_handle` of `0` attaches a top-level root container.

### `0x4e96` / `0x4e97` `BOUNDS_UPDATE` / `BATCH_BOUNDS_UPDATE`

Each entry is `20 B`: `handle (u32 LE)` + `x, y, w, h (i32 LE)`. `0x4e97` repeats `count_prefix + 1` entries (e.g., `flags = 7` → `8 × 20 = 160 B`). A value of `-1` (`0xffffffff`) marks an unchanged/auto dimension.

### `0x4e98` `STATE_ANIMATION` (batched via `count_prefix`)

Each entry is `16 B`: `handle (u32 LE)` + `mode (u32 LE)` + `value (u32 LE)` + `duration_ms (u32 LE)`.
All `58/58` frames in the full capture matched `len == (flags + 1) * 16`:
* `mode = 1`: alpha fade (`value = 0..255`, `duration_ms = 0 / 250 / 300 / 500`)
* `mode = 2`: state transition (`value = 0 / 1`, `duration_ms = 250`)
* `mode = 4`: enable / show / hide (`value = 0 / 1`, `duration_ms = 1 / 500`)
* `mode = 0x00200000`: boolean flag toggle (`value = 0 / 1`, `duration_ms = 0`)

### `0x4e99` / `0x4e9a` `BATCH_LAYOUT` / `BATCH_CHILD_LAYOUT`

Both opcodes share the exact same `12 B + item_count × 40 B` wire structure (observed `batch_flags`: `0x4e99` → `0x0`, `0x20000`, `0x60000`; `0x4e9a` → `0x0`, `0x40000`):

```text
Header (12 B):
  0   4  u32 LE  target_handle (0 = root viewport)
  4   4  u32 LE  flags (0x4e99: 0x0, 0x20000, 0x60000; 0x4e9a: 0x0, 0x40000)
  8   4  u32 LE  item_count

Repeated item_count times (40 B each):
  0   4  u32 LE  action (1 = show/place/resize, 2 = hide/fade, 4 = state flag, 0x1000 = node ref/scroll)
  4   4  u32 LE  param0 (observed: 0, 2)
  8   4  u32 LE  parent_handle
  12  4  u32 LE  node_handle
  16  4  i32 LE  x (signed; e.g. -2940 for off-screen slide)
  20  4  i32 LE  y
  24  4  i32 LE  w
  28  4  i32 LE  h
  32  4  u32 LE  f8 (opacity 0x00/0x32/0x80/0xff, flag 2, or node_id when action=0x1000)
  36  4  u32 LE  f9 (opacity 0x00/0x32/0x80/0xff, flag 1, or 0)
```

### `0x4ea3` `MODAL_DIALOG`

* **S→C (`68 B`):** `<dialog_id: u32, 0: u32, 71: u32, 1: u32, msg_len: u32 (48)>` + `<48 B string>`
* **C→S (`16 B`):** `<dialog_id: u32, 0: u32, 1: u32, 0x0000056c: u32>`

### `0x4ea4` `TEXT_INPUT_DIALOG` (`208 B`)

* `[0..3]`: `handle (u32 LE)` (matches `0x4ef0`)
* `[4..23]`: `slString` title (observed `len=15`, padded)
* `[24..39]`: `slString` value/marker (observed `len=9`, prefixed `c5 81`, padded)
* `[40..63]`: `6 × u32 LE` flags/keycodes (`0x7fff, 0x0800001d, 0x44, 0x45, 0x0800003b, 0x08000031`)
* `[64..207]`: sequence of `9` 4-byte-aligned length-prefixed strings

### `0x4ea8` `BATCH_SIZING` (batched via `count_prefix`)

Each entry is `20 B`: `handle (u32 LE)` + `reserved (u32 LE, 0)` + `flags (u32 LE)` + `w (i32 LE)` + `h (i32 LE)`.

### `0x4ec8` `TIMER_PROGRESS` (`12 B`)

`handle (u32 LE)` + `reserved (u32 LE, 0)` + `value1 (u16 LE)` + `value2 (u16 LE)` (observed: `2000, 2000` ms).
