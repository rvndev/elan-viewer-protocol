# System Configuration Wizard (Observed Structure)

The controller's `System Configuration` mode uses **no separate config-read/write opcodes** — every form, dropdown, checkbox, stepper, and modal is rendered over TCP `2198` using the exact same `*4e92` / `*4e95` remote-UI tree and `0x4ee9` touch events.

> All values, identifiers, and addresses below are generic/sanitized placeholders. No PINs or credentials are stored in this repository.

## Entering Configuration Mode

* A drag/swipe gesture on the top bar uses **`0x4eec` (`DRAG_EVENT`, `20 B`)** (`<parent_h, node_h, state, x, y>`) to reveal the PIN-protected `Installer Access` screen.
* The `Installer Access` screen renders a standard 10-digit keypad (`0`–`9`), `Finish`, `Log Out`, and firmware/MCU version metadata.

## Wizard Menu Sections

A `scroll_grid` menu lists 7 configuration entries (`bg_button` rows):

1. **`Configure Chassis`**
   * *Turn-On Mode:* radio options (`Constant`, `Audio Sense`) + `Apply`
   * *Ethernet Configuration:* `Enable DHCP` (`Yes`/`No`), static fields (`Address`, `Subnet`, `Gateway`, `DNS`) + `Apply`
   * *Extender Chassis Configuration* & *Home Theater Chassis Configuration:* status (`Not Installed`), `Add` / `Remove`
2. **`Configure Sources`**
   * *Source Configuration:* `Add` + `scroll_grid` of network streamer cards (`Remove`, `Server Address`, `Player Name`). Clicking a `Player Name` opens the **`Set Player Name`** modal (`0x4ef0` → `0x4ea4`).
   * *Master Chassis Source Assignment:* 6 source rows (`Source 1`–`6`) with `Assign Source` modal picker (`< NONE >` + players, `Cancel` / `Ok`) and `Input Level` dropdown (`+6 dB`, `+3 dB`, `0 dB`, `-3 dB`, `-6 dB`)
3. **`Configure Zones`**
   * *Zone Name:* 6 rows (`Zone 1`–`6`) with editable name labels
   * *Tone Defaults:* `Bass`, `Treble`, `Loudness` (`On`/`Off`), `Power On Behavior` (`Last Set`/`Default`) + `Apply`
   * *Volume Defaults:* `Line Out Volume` (`Variable`/`Fixed`), `Zone On Volume`, `Max Volume` + `Apply`
   * *WHM & Paging Configuration:* `WHM Enabled`, `Paging Enabled`, `Paging Volume` + `Apply`
   * Navigating away with a dirty form triggers a confirmation modal (`Discard` / `Save`, `0x4ea3`)
4. **`Configure User Interfaces`**
   * *User Interface Configuration:* client cards (e.g., `THIS DEVICE`), `Primary Zone` modal picker, `Select Other Zones` modal (`Cancel` / `Ok`; no `Test` button on `THIS DEVICE`)
   * *User Interface Language Selection:* next wizard step after User Interface Configuration
5. **`Configure Home Theater TV`** *(grayed out when no HT chassis is installed)*
6. **`Configure Handheld Remote`** *(grayed out when none is installed)*
7. **`Configure Keypads`**
   * *Keypad Configuration:* `scroll_grid` of accordion `KP7` and `TP4` cards (expanding one auto-collapses the previous), each with `Zone` picker, **4 source slots**, **4 favorite slots**, and `Remove` (source/favorite slots disabled when `Zone` is `< NONE >`)

## New Control Types Encountered

The Home/Media Play Queue overlay and `Select Other Zones` modal introduced 4 additional `*4e92` control types, all now supported in [ui-tree.ts](../../src/ui-tree.ts):

* `0x09` (`queue_panel`): `9 B` body (wraps `0x03` slot child)
* `0x0c` (`icon_trio`): `12 B` body (`3 × u32 LE` icon IDs)
* `0x0d` (`wrapper`): `0 B` body (wraps `0x02` image)
* `0x0f` (`marker`): `0 B` body
