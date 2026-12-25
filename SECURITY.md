# Security Notes

The Core Brands / ELAN Viewer protocol documented here is **unencrypted** and, on tested firmware (`SpeakerCraft MRA-664 1.4 Build 527.0`), accepts local LAN connections with no password when none is configured.

## Operational Warnings

- **Do not expose TCP `2198` or UDP `444` to the public internet.** Keep controllers on an isolated LAN / VLAN.
- **Avoid malformed `0x4e20` or unpaced `0x4ee9` frames on live hardware:**
  - Sending an empty (`len=0`) `VIEWER_REGISTER` (`0x4e20`) restarts the viewer daemon (`ECONNREFUSED` for ~25 seconds before automatic recovery).
  - Sending back-to-back `TOUCH_EVENT` (`0x4ee9`) tap pairs on different controls with zero delay can also restart the viewer daemon.
  - `ViewerClient.tap()` paces `DOWN` → `UP` (default `100 ms`) and serializes consecutive taps (default `150 ms` gap).

## Scope

This repository is strictly for interoperability research and documentation on user-owned hardware. Do not open issues containing credentials, PINs, firmware dumps, or private network identifiers.
