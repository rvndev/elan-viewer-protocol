import assert from "node:assert/strict";
import dgram from "node:dgram";
import net from "node:net";
import { describe, test } from "node:test";
import { discoverControllers, ViewerClient } from "../src/client.ts";
import {
  CONNECT_BANNER,
  DISCOVERY_REPLY_EXTENDED,
  DISCOVERY_REPLY_VIEWER,
  encodeFrame,
  FrameDecoder,
  Opcode,
} from "../src/protocol.ts";

function startMockController(opts: {
  loginStatus?: number;
  onTouch?: (action: number, ts: number) => void;
} = {}): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let bannerSeen = false;
      let buf = new Uint8Array(0);
      const decoder = new FrameDecoder();

      sock.on("data", (chunk: Buffer) => {
        const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        let rest = bytes;
        if (!bannerSeen) {
          const merged = new Uint8Array(buf.length + bytes.length);
          merged.set(buf, 0);
          merged.set(bytes, buf.length);
          const text = new TextDecoder().decode(merged);
          if (!text.startsWith(CONNECT_BANNER)) {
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
            new DataView(resp.buffer).setUint32(0, opts.loginStatus ?? 1, true);
            sock.write(encodeFrame(f.flags, Opcode.LOGIN_ANSWER, resp));
          } else if (f.opcode === Opcode.PING) {
            sock.write(encodeFrame(f.flags, Opcode.PONG));
          } else if (f.opcode === Opcode.VIEWER_REGISTER) {
            const ack = new Uint8Array(8);
            const dv = new DataView(ack.buffer);
            dv.setUint32(0, 0xdeadbeef, true);
            dv.setUint32(4, 1, true);
            sock.write(encodeFrame(f.flags, Opcode.VIEWER_ACK, ack));
            sock.write(encodeFrame(0, Opcode.UI_READY));
          } else if (f.opcode === Opcode.TOUCH_EVENT && f.payload.length === 12) {
            const action = new DataView(
              f.payload.buffer,
              f.payload.byteOffset,
              f.payload.byteLength,
            ).getUint32(8, true);
            opts.onTouch?.(action, performance.now());
          }
        }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

describe("ViewerClient (loopback mock)", () => {
  test("completes handshake, ping, register, and paced tap()", async () => {
    const events: Array<{ action: number; ts: number }> = [];
    const mock = await startMockController({
      onTouch: (action, ts) => events.push({ action, ts }),
    });
    const client = new ViewerClient({
      host: "127.0.0.1",
      port: mock.port,
      tapHoldMs: 40,
      minTapGapMs: 50,
    });

    try {
      await client.connect();
      const rtt = await client.ping();
      assert.ok(rtt >= 0);

      const reg = await client.registerViewer();
      assert.equal(reg.sessionToken, 0xdeadbeef);

      await client.tap(0x10, 0x20);
      await client.collectFor(30);

      assert.equal(events.length, 2);
      assert.equal(events[0]!.action, 1); // DOWN
      assert.equal(events[1]!.action, 0); // UP
      assert.ok(
        events[1]!.ts - events[0]!.ts >= 30,
        `expected paced DOWN->UP delay, got ${events[1]!.ts - events[0]!.ts}ms`,
      );
    } finally {
      await client.close();
      await mock.close();
    }
  });

  test("rejects LOGIN when status === 0", async () => {
    const mock = await startMockController({ loginStatus: 0 });
    const client = new ViewerClient({ host: "127.0.0.1", port: mock.port });
    try {
      await assert.rejects(() => client.connect(), /LOGIN/i);
    } finally {
      await client.close();
      await mock.close();
    }
  });

  test("serializes overlapping tap() calls with hold and inter-tap gap", async () => {
    const events: Array<{ action: number; ts: number }> = [];
    const mock = await startMockController({
      onTouch: (action, ts) => events.push({ action, ts }),
    });
    const client = new ViewerClient({
      host: "127.0.0.1",
      port: mock.port,
      tapHoldMs: 30,
      minTapGapMs: 40,
    });
    try {
      await client.connect();
      await Promise.all([
        client.tap(0x10, 0x20),
        client.tap(0x10, 0x21),
        client.tap(0x10, 0x22),
      ]);
      await client.collectFor(30);
      assert.deepEqual(
        events.map((e) => e.action),
        [1, 0, 1, 0, 1, 0],
      );
      // Total duration covers 3 holds (30ms) + 2 inter-tap gaps (40ms) = 170ms
      const totalSpan = events[5]!.ts - events[0]!.ts;
      assert.ok(totalSpan >= 140, `expected paced span >= 140ms, got ${totalSpan.toFixed(1)}ms`);
    } finally {
      await client.close();
      await mock.close();
    }
  });

  test("registerViewer() throws cleanly when not connected", async () => {
    const client = new ViewerClient({ host: "127.0.0.1", port: 1 });
    await assert.rejects(() => client.registerViewer(), /not connected/i);
  });

  test("discovers viewer and extended replies over loopback UDP", async () => {
    const responder = dgram.createSocket("udp4");
    await new Promise<void>((res) => responder.bind(0, "127.0.0.1", res));
    const port = responder.address().port;

    responder.on("message", (msg, rinfo) => {
      if (msg.length < 4) return;
      const magic = msg.readUInt32LE(0);
      if (magic === 0x00000001) {
        const reply = Buffer.alloc(40);
        reply.writeUInt32LE(DISCOVERY_REPLY_VIEWER, 0);
        reply.set([192, 0, 2, 10], 4);
        reply.writeUInt16LE(2198, 8);
        reply.writeUInt16LE(0x4001, 10);
        reply.write("LAB-CTRL", 12, "ascii");
        responder.send(reply, rinfo.port, rinfo.address);
      } else if (magic === 0x00004847) {
        const reply = Buffer.alloc(180);
        reply.writeUInt32LE(DISCOVERY_REPLY_EXTENDED, 0);
        reply.set([192, 0, 2, 10], 4);
        reply.writeUInt32LE(0x40082000, 8);
        reply.write("LAB-CTRL", 12, "ascii");
        reply.write("F8572EXXXXXX", 40, "ascii");
        responder.send(reply, rinfo.port, rinfo.address);
      }
    });

    try {
      const viewer = await discoverControllers({
        broadcastAddress: "127.0.0.1",
        port,
        timeoutMs: 120,
        kind: "viewer",
      });
      assert.equal(viewer.length, 1);
      assert.equal(viewer[0]!.ip, "192.0.2.10");
      assert.equal(viewer[0]!.sourceIp, "127.0.0.1");

      const ext = await discoverControllers({
        broadcastAddress: "127.0.0.1",
        port,
        timeoutMs: 120,
        kind: "extended",
      });
      assert.equal(ext.length, 1);
      assert.equal(ext[0]!.mac, "F8572EXXXXXX");
    } finally {
      await new Promise<void>((res) => responder.close(() => res()));
    }
  });
});
