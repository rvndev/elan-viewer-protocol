#!/usr/bin/env python3
"""Zero-dependency Python smoke-test probe for the Core Brands / ELAN Viewer protocol.

Supports:
  python3 tools/probe.py discover [--extended] [--broadcast <ip>] [--timeout <sec>] [--json]
  python3 tools/probe.py ping <host> [--port 2198] [--json]
  python3 tools/probe.py inspect <host> [--port 2198] [--wait <sec>] [--json]
"""

from __future__ import annotations

import argparse
import json
import socket
import struct
import sys
import time

DEFAULT_PORT = 2198
DISCOVERY_PORT = 444
MAX_FRAME_PAYLOAD = 16 * 1024 * 1024
CONNECT_BANNER = b"CONNECTSERVERHOST\r\n\r\n"

OPCODE_NAMES = {
    0x000E: "CHALLENGE_QUERY",
    0x000F: "CHALLENGE_ANSWER",
    0x0010: "PING",
    0x0011: "PONG",
    0x001B: "LOGIN",
    0x001C: "LOGIN_ANSWER",
    0x4E20: "VIEWER_REGISTER",
    0x4E21: "VIEWER_ACK",
    0x4E8E: "STYLE_OR_RESOURCE",
    0x4E90: "UI_READY",
    0x4E91: "ROOT_WINDOW",
    0x4E92: "UI_TREE",
    0x4E93: "ATTACH_CHILD",
    0x4E94: "SESSION_STATE",
    0x4E95: "LABEL_OR_ICON_UPDATE",
    0x4E96: "BOUNDS_UPDATE",
    0x4E97: "BATCH_BOUNDS_UPDATE",
    0x4E98: "STATE_ANIMATION",
    0x4E99: "BATCH_LAYOUT",
    0x4E9A: "BATCH_CHILD_LAYOUT",
    0x4E9C: "COMMIT_CONTAINER",
    0x4E9D: "ASSET_RESPONSE",
    0x4EA3: "MODAL_DIALOG",
    0x4EA4: "TEXT_INPUT_DIALOG",
    0x4EA5: "EMPTY_A5",
    0x4EA8: "BATCH_SIZING",
    0x4EBC: "DEVICE_INFO",
    0x4EC1: "LAYOUT_METRICS",
    0x4EC2: "CONFIG_METRICS",
    0x4EC6: "ASSET_CACHE_PROBE",
    0x4EC7: "ASSET_CACHE_PROBE_ALT",
    0x4EC8: "TIMER_PROGRESS",
    0x4ECD: "THEME_TABLE",
    0x4ECF: "EMPTY_CF",
    0x4EE9: "TOUCH_EVENT",
    0x4EEB: "ASSET_REQUEST",
    0x4EEC: "DRAG_EVENT",
    0x4EF0: "TEXT_INPUT_REQUEST",
}


def send_frame(sock: socket.socket, flags: int, opcode: int, payload: bytes = b"") -> None:
    sock.sendall(struct.pack("<HHI", flags, opcode, len(payload)) + payload)


def recv_frame(sock: socket.socket, timeout: float = 2.0) -> tuple[int, int, bytes] | None:
    sock.settimeout(timeout)
    hdr = b""
    while len(hdr) < 8:
        chunk = sock.recv(8 - len(hdr))
        if not chunk:
            return None
        hdr += chunk
    flags, opcode, length = struct.unpack("<HHI", hdr)
    if length > MAX_FRAME_PAYLOAD:
        raise RuntimeError(f"Refusing oversized frame payload ({length} bytes, opcode=0x{opcode:04x})")
    body = b""
    while len(body) < length:
        chunk = sock.recv(length - len(body))
        if not chunk:
            return None
        body += chunk
    return flags, opcode, body


def sl_string(text: str) -> bytes:
    raw = text.encode("utf-8")
    pad = (4 - (len(raw) % 4)) % 4
    return struct.pack("<I", len(raw)) + raw + (b"\x00" * pad)


def viewer_register_payload(
    landscape: tuple[int, int] = (1280, 720),
    portrait: tuple[int, int] = (720, 1280),
    capabilities: int = 0,
    dpi: tuple[int, int] = (160, 160),
) -> bytes:
    return struct.pack(
        "<15I",
        0,
        capabilities,
        landscape[0],
        landscape[1],
        portrait[0],
        portrait[1],
        0,
        0,
        dpi[0],
        dpi[1],
        0,
        0,
        0x03FE,
        0,
        0,
    )


def cmd_discover(args: argparse.Namespace) -> int:
    query = struct.pack("<II", 0x4847 if args.extended else 0x00000001, 0)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    deadline = time.monotonic() + args.timeout
    seen: dict[tuple[str, str, int], dict[str, object]] = {}
    try:
        sock.sendto(query, (args.broadcast, args.port))
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                break
            sock.settimeout(rem)
            try:
                data, addr = sock.recvfrom(1024)
            except socket.timeout:
                break
            if len(data) < 12:
                continue
            magic = struct.unpack_from("<I", data, 0)[0]
            ip = socket.inet_ntoa(data[4:8])
            if magic == 0x00000002 and len(data) >= 40:
                port, flags = struct.unpack_from("<HH", data, 8)
                name = data[12:40].split(b"\x00", 1)[0].decode("ascii", "replace")
                seen[("viewer", ip, port)] = {
                    "kind": "viewer",
                    "ip": ip,
                    "sourceIp": addr[0],
                    "port": port,
                    "flags": f"0x{flags:04x}",
                    "name": name,
                }
            elif magic == 0x00004848 and len(data) >= 180:
                flags = struct.unpack_from("<I", data, 8)[0]
                name = data[12:40].split(b"\x00", 1)[0].decode("ascii", "replace")
                mac = data[40:180].split(b"\x00", 1)[0].decode("ascii", "replace")
                seen[("extended", ip, DEFAULT_PORT)] = {
                    "kind": "extended",
                    "ip": ip,
                    "sourceIp": addr[0],
                    "port": DEFAULT_PORT,
                    "flags": f"0x{flags:08x}",
                    "name": name,
                    "mac": mac,
                }
    finally:
        sock.close()

    results = list(seen.values())
    if args.json:
        print(json.dumps(results, indent=2))
        return 0
    if not results:
        print("No controllers found.")
        return 1
    for r in results:
        mac = f"  mac={r['mac']}" if "mac" in r else ""
        src = f"  from={r['sourceIp']}" if r["sourceIp"] != r["ip"] else ""
        print(f"{r['ip']}:{r['port']}  kind={r['kind']}  flags={r['flags']}  name=\"{r['name']}\"{mac}{src}")
    return 0


def connect_and_login(host: str, port: int) -> socket.socket:
    sock = socket.create_connection((host, port), timeout=5.0)
    try:
        sock.sendall(CONNECT_BANNER)
        send_frame(sock, 1, 0x000E)
        ch = recv_frame(sock, 3.0)
        if not ch or ch[1] != 0x000F:
            raise RuntimeError(f"Unexpected challenge response: {ch}")
        login = (
            struct.pack("<II", 1105, 0)
            + sl_string("elan-viewer-py/0.1")
            + (b"\x00" * 16)
            + struct.pack("<I", 2)
        )
        send_frame(sock, 2, 0x001B, login)
        la = recv_frame(sock, 3.0)
        if not la or la[1] != 0x001C or len(la[2]) < 4:
            raise RuntimeError(f"Unexpected login response: {la}")
        status = struct.unpack_from("<I", la[2], 0)[0]
        if status == 0:
            raise RuntimeError("Controller rejected LOGIN (status=0)")
        return sock
    except Exception:
        sock.close()
        raise


def cmd_ping(args: argparse.Namespace) -> int:
    sock = connect_and_login(args.host, args.port)
    try:
        seq = 3
        t0 = time.monotonic()
        send_frame(sock, seq, 0x0010)
        deadline = t0 + 3.0
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                print("Timed out waiting for PONG", file=sys.stderr)
                return 1
            reply = recv_frame(sock, rem)
            if reply is None:
                print("Connection closed waiting for PONG", file=sys.stderr)
                return 1
            if reply[1] == 0x0011 and reply[0] == seq:
                rtt = (time.monotonic() - t0) * 1000.0
                if args.json:
                    print(json.dumps({"host": args.host, "port": args.port, "rttMs": round(rtt, 2)}, indent=2))
                else:
                    print(f"PONG from {args.host}:{args.port} in {rtt:.1f} ms")
                return 0
    finally:
        sock.close()


def cmd_inspect(args: argparse.Namespace) -> int:
    sock = connect_and_login(args.host, args.port)
    try:
        send_frame(sock, 3, 0x4E20, viewer_register_payload())
        counts: dict[str, int] = {}
        total_bytes = 0
        total_frames = 0
        deadline = time.monotonic() + args.wait
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                break
            try:
                frame = recv_frame(sock, min(0.5, rem))
                if frame is None:
                    break
                _, op, body = frame
                total_frames += 1
                total_bytes += 8 + len(body)
                key = f"0x{op:04x} ({OPCODE_NAMES.get(op, 'UNKNOWN')})"
                counts[key] = counts.get(key, 0) + 1
            except socket.timeout:
                break
        if args.json:
            print(
                json.dumps(
                    {
                        "host": args.host,
                        "port": args.port,
                        "frames": total_frames,
                        "bytes": total_bytes,
                        "opcodes": dict(sorted(counts.items(), key=lambda kv: -kv[1])),
                    },
                    indent=2,
                )
            )
        else:
            print(f"Connected: {args.host}:{args.port}")
            print(f"Frames: {total_frames} ({total_bytes} bytes)")
            for key, count in sorted(counts.items(), key=lambda kv: -kv[1]):
                print(f"  {key}  {count}")
        return 0
    finally:
        sock.close()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="ELAN Viewer protocol smoke-test probe")
    sub = parser.add_subparsers(dest="command", required=True)

    p_disc = sub.add_parser("discover", help="Broadcast UDP :444 discovery")
    p_disc.add_argument("--extended", action="store_true")
    p_disc.add_argument("--broadcast", default="255.255.255.255")
    p_disc.add_argument("--port", type=int, default=DISCOVERY_PORT)
    p_disc.add_argument("--timeout", type=float, default=1.5)
    p_disc.add_argument("--json", action="store_true")
    p_disc.set_defaults(func=cmd_discover)

    p_ping = sub.add_parser("ping", help="Handshake and PING/PONG")
    p_ping.add_argument("host")
    p_ping.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_ping.add_argument("--json", action="store_true")
    p_ping.set_defaults(func=cmd_ping)

    p_insp = sub.add_parser("inspect", help="Register headless viewer and summarize startup frames")
    p_insp.add_argument("host")
    p_insp.add_argument("--port", type=int, default=DEFAULT_PORT)
    p_insp.add_argument("--wait", type=float, default=2.0)
    p_insp.add_argument("--json", action="store_true")
    p_insp.set_defaults(func=cmd_inspect)

    args = parser.parse_args(argv[1:])
    try:
        return args.func(args)
    except (OSError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
