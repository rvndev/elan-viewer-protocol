# Contributing

Contributions are welcome — especially protocol captures, opcode findings, and compatibility reports from other Core Brands / ELAN Viewer controllers (**Niles MRC-6430 / Auriel**, **ELAN g!**, and newer **SpeakerCraft MRA-664** firmware).

## Before Submitting Any Issue or PR

**Strict sanitization checklist** — never include:

- Raw `.pcap` / `.pcapng` / `.har` / `.jsonl` capture files
- Real LAN IP addresses (use RFC 5737 examples such as `192.0.2.10`)
- Full MAC addresses (use `F8:57:2E:XX:XX:XX` or `F8572EXXXXXX`)
- Serial numbers, PINs, passwords, or auth tokens
- Personal hostnames, usernames, local file paths, room/zone names, or media titles

## Testing a New Controller or Firmware

1. Check UDP `444` discovery and TCP `2198` handshake with the zero-dependency probe:
   ```bash
   python3 tools/probe.py discover --extended
   python3 tools/probe.py ping 192.0.2.10
   python3 tools/probe.py inspect 192.0.2.10
   ```
2. For a cold-start capture, start `tcpdump` *before* launching the viewer app:
   ```bash
   tcpdump -i <iface> -s 0 -U -w lab_session.pcap host 192.0.2.10
   ```
3. Report the controller model, firmware build, opcode counts, and any unknown `ctrl_type` values or parse errors — with all private identifiers redacted.

## Local Verification

Requires **Node.js `>= 22.18`** and **Python `>= 3.9`**:

```bash
npm install
npm run typecheck
npm run build
npm test
python3 -m py_compile tools/probe.py
luac -p tools/elan_viewer.lua
```

Keep runtime dependencies at zero (`src/` uses only Web standards and `node:net` / `node:dgram`).
