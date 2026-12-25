# Wireshark Dissector & Packet Inspection

The repository includes a standalone Wireshark Lua dissector (`tools/elan_viewer.lua`) for both:

* **TCP port `2198`** — HomeLogic framing + `0x4eXX` Viewer opcodes
* **UDP port `444`** — Discovery queries (`0x00000001`, `0x00004847`) and replies (`0x00000002`, `0x00004848`)

## Installing the Dissector

Copy or symlink `tools/elan_viewer.lua` into your Wireshark personal plugins directory:

* **Linux:** `~/.local/lib/wireshark/plugins/elan_viewer.lua`
* **macOS:** `~/.config/wireshark/plugins/elan_viewer.lua`
* **Windows:** `%APPDATA%\Wireshark\plugins\elan_viewer.lua`

Reload Lua plugins in Wireshark (`Analyze → Reload Lua Plugins`).

## Useful Display Filters

```text
# All Viewer protocol traffic
elan_viewer

# Exclude bulk image asset transfers
elan_viewer && elan_viewer.opcode != 0x4e9d && elan_viewer.opcode != 0x4eeb

# Only button presses
elan_viewer.opcode == 0x4ee9

# Only UI tree & label updates
elan_viewer.opcode == 0x4e92 || elan_viewer.opcode == 0x4e95

# Only UDP discovery packets
elan_discovery
```

## Capturing Cleanly in a Lab

```bash
# Capture only controller traffic (replace with your lab controller IP)
tcpdump -i <iface> -s 0 -U -w lab_session.pcap host 192.0.2.10
```

> Never commit `.pcap` / `.pcapng` files containing real network addresses, MAC addresses, or personal room/media labels. `.gitignore` excludes them by default.
