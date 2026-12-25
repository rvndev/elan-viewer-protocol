import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { describe, test } from "node:test";
import {
  CONNECT_BANNER,
  encodeFrame,
  encodeUiString,
  FrameDecoder,
  Opcode,
} from "../src/protocol.ts";
import { ControlType } from "../src/ui-tree.ts";

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function u32(v: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v >>> 0, true);
  return out;
}

function node(
  handle: number,
  type: number,
  cc: number,
  flags: number,
  body: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const hdr = new Uint8Array(28);
  const dv = new DataView(hdr.buffer);
  dv.setUint32(0, handle, true);
  dv.setUint8(4, type);
  dv.setUint8(5, cc);
  dv.setUint16(6, flags, true);
  return concat([hdr, body]);
}

function buildStartupTree(): Uint8Array {
  const lbl = (s: string) => concat([encodeUiString(s, false), new Uint8Array(7)]);
  return concat([
    u32(0),
    node(0x100, ControlType.CONTAINER, 3, 0),
    // Visible button "Apply" #1
    node(0x201, ControlType.BUTTON, 1, 0x2ff0, new Uint8Array(12)),
    node(0x202, ControlType.LABEL, 0, 0, lbl("Apply")),
    // Visible button "Apply" #2 (ambiguous)
    node(0x203, ControlType.BUTTON, 1, 0x2ff0, new Uint8Array(12)),
    node(0x204, ControlType.LABEL, 0, 0, lbl("Apply")),
    // Container that will be hidden via 0x4e98
    node(0x300, ControlType.CONTAINER, 1, 0),
    node(0x301, ControlType.BUTTON, 1, 0x2ff0, new Uint8Array(12)),
    node(0x302, ControlType.LABEL, 0, 0, lbl("Ghost")),
  ]);
}

function startScriptedMock(): Promise<{
  port: number;
  touches: number[][];
  close: () => Promise<void>;
}> {
  const touches: number[][] = [];
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let bannerSeen = false;
      let buf: Uint8Array = new Uint8Array(0);
      const decoder = new FrameDecoder();

      sock.on("data", (chunk: Buffer) => {
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        let rest = bytes;
        if (!bannerSeen) {
          const merged = concat([buf, bytes]);
          if (!new TextDecoder().decode(merged).startsWith(CONNECT_BANNER)) {
            buf = merged;
            return;
          }
          bannerSeen = true;
          rest = merged.subarray(CONNECT_BANNER.length);
          buf = new Uint8Array(0);
        }

        for (const f of decoder.push(rest)) {
          if (f.opcode === Opcode.CHALLENGE_QUERY) {
            sock.write(encodeFrame(f.flags, Opcode.CHALLENGE_ANSWER, new Uint8Array(4)));
          } else if (f.opcode === Opcode.LOGIN) {
            const resp = new Uint8Array(20);
            new DataView(resp.buffer).setUint32(0, 1, true);
            sock.write(encodeFrame(f.flags, Opcode.LOGIN_ANSWER, resp));
          } else if (f.opcode === Opcode.VIEWER_REGISTER) {
            const ack = new Uint8Array(8);
            const dv = new DataView(ack.buffer);
            dv.setUint32(0, 0x1234, true);
            dv.setUint32(4, 1, true);
            const hide = new Uint8Array(16);
            const hdv = new DataView(hide.buffer);
            hdv.setUint32(0, 0x300, true);
            hdv.setUint32(4, 4, true);
            hdv.setUint32(8, 0, true);
            hdv.setUint32(12, 1, true);
            sock.write(encodeFrame(f.flags, Opcode.VIEWER_ACK, ack));
            sock.write(encodeFrame(0, Opcode.UI_TREE, buildStartupTree()));
            sock.write(encodeFrame(0, Opcode.STATE_ANIMATION, hide));
            sock.write(encodeFrame(0, Opcode.UI_READY));
          } else if (f.opcode === Opcode.TOUCH_EVENT && f.payload.length === 12) {
            const dv = new DataView(f.payload.buffer, f.payload.byteOffset, 12);
            touches.push([dv.getUint32(0, true), dv.getUint32(4, true), dv.getUint32(8, true)]);
          }
        }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        touches,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

function runCli(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/cli.ts", ...args], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("CLI end-to-end (loopback mock)", () => {
  test("rejects hidden label, refuses ambiguity, and supports --index --dry-run", async () => {
    const mock = await startScriptedMock();
    const base = ["--host", "127.0.0.1", "--port", String(mock.port), "--wait", "50"];
    try {
      // Hidden container's button must NEVER be tapped
      const hidden = await runCli(["press", ...base, "--label", "Ghost"]);
      assert.equal(hidden.code, 1);
      assert.equal(mock.touches.length, 0);

      // Ambiguous visible label must fail without touching
      const ambig = await runCli(["press", ...base, "--label", "Apply"]);
      assert.equal(ambig.code, 1);
      assert.match(ambig.stderr, /--index/i);
      assert.equal(mock.touches.length, 0);

      // --index + --dry-run succeeds without touching
      const dry = await runCli(["press", ...base, "--label", "Apply", "--index", "2", "--dry-run", "--json"]);
      assert.equal(dry.code, 0);
      assert.equal(JSON.parse(dry.stdout).controlHandle, "0x00000203");
      assert.equal(mock.touches.length, 0);

      // labels --json omits hidden Ghost
      const labels = await runCli(["labels", ...base, "--json"]);
      assert.equal(labels.code, 0);
      const parsed = JSON.parse(labels.stdout) as Array<{ text: string }>;
      assert.ok(parsed.every((l) => l.text !== "Ghost"));
    } finally {
      await mock.close();
    }
  });
});
