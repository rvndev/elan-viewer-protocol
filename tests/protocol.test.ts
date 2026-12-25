import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  align4,
  decodeLabelStyle,
  decodeSlString,
  decodeUiString,
  DISCOVERY_QUERY_EXTENDED,
  DISCOVERY_QUERY_VIEWER,
  DISCOVERY_REPLY_EXTENDED,
  DISCOVERY_REPLY_VIEWER,
  encodeDiscoveryQuery,
  encodeDragEvent,
  encodeFrame,
  encodeLoginPayload,
  encodeSlString,
  encodeTextInputRequest,
  encodeTouchEvent,
  encodeUiString,
  encodeViewerRegisterPayload,
  FrameDecoder,
  LayoutBatchAction,
  Opcode,
  parseAssetResponsePayload,
  parseAttachChildPayload,
  parseBoundsUpdatePayload,
  parseDiscoveryReply,
  parseGradientPayload,
  parseLayoutBatchPayload,
  parseSizingBatchPayload,
  parseStateAnimationPayload,
  parseTimerProgressPayload,
  StateAnimationMode,
  TouchAction,
} from "../src/protocol.ts";

describe("Frame codec", () => {
  test("encodes and decodes frames across split TCP chunks", () => {
    const f1 = encodeFrame(1, Opcode.CHALLENGE_QUERY);
    const f2 = encodeFrame(2, Opcode.TOUCH_EVENT, new Uint8Array([1, 2, 3, 4]));
    const combined = new Uint8Array(f1.length + f2.length);
    combined.set(f1, 0);
    combined.set(f2, f1.length);

    const decoder = new FrameDecoder();
    assert.equal(decoder.push(combined.subarray(0, 3)).length, 0);
    assert.deepEqual(decoder.push(combined.subarray(3, 10)), [
      { flags: 1, opcode: Opcode.CHALLENGE_QUERY, payload: new Uint8Array(0) },
    ]);
    assert.deepEqual(decoder.push(combined.subarray(10)), [
      {
        flags: 2,
        opcode: Opcode.TOUCH_EVENT,
        payload: new Uint8Array([1, 2, 3, 4]),
      },
    ]);
    assert.equal(decoder.bufferedBytes, 0);
  });
});

describe("String codecs", () => {
  test("align4 avoids signed 32-bit overflow", () => {
    assert.equal(align4(0), 0);
    assert.equal(align4(1), 4);
    assert.equal(align4(4), 4);
    assert.equal(align4(0x7ffffffd), 0x80000000);
    assert.throws(() => align4(-1));
  });

  test("rejects oversized FrameDecoder payloads", () => {
    const decoder = new FrameDecoder(1024);
    const hdr = new Uint8Array(8);
    new DataView(hdr.buffer).setUint32(4, 2048, true);
    assert.throws(() => decoder.push(hdr), /exceeds maximum/i);
  });

  test("round-trips 4-byte aligned slString", () => {
    const encoded = encodeSlString("lab-client/1.0");
    assert.equal(encoded.length % 4, 0);
    const decoded = decodeSlString(encoded, 0);
    assert.equal(decoded.value, "lab-client/1.0");
    assert.equal(decoded.nextOffset, encoded.length);
  });

  test("round-trips ASCII and UTF-16LE UI strings", () => {
    const ascii = encodeUiString("Living Room", false);
    const aDec = decodeUiString(ascii, 0);
    assert.equal(aDec.isUtf16, false);
    assert.equal(aDec.value, "Living Room");

    const utf16 = encodeUiString("Café Audio", true);
    const uDec = decodeUiString(utf16, 0);
    assert.equal(uDec.isUtf16, true);
    assert.equal(uDec.value, "Café Audio");
  });
});

describe("Session payloads", () => {
  test("encodes login payload with schema, client string, digest, and procId", () => {
    const p = encodeLoginPayload({ schemaVersion: 1105, clientName: "lab" });
    const dv = new DataView(p.buffer);
    assert.equal(dv.getUint32(0, true), 1105);
    assert.equal(dv.getUint32(4, true), 0);
    assert.equal(decodeSlString(p, 8).value, "lab");
    assert.equal(dv.getUint32(p.length - 4, true), 2);
  });

  test("encodes non-empty 60-byte viewer register payload", () => {
    const p = encodeViewerRegisterPayload({
      landscapeWidth: 1280,
      landscapeHeight: 720,
      portraitWidth: 720,
      portraitHeight: 1280,
      capabilities: 0,
    });
    const dv = new DataView(p.buffer);
    assert.equal(p.length, 60);
    assert.equal(dv.getUint32(4, true), 0);
    assert.equal(dv.getUint32(8, true), 1280);
    assert.equal(dv.getUint32(12, true), 720);
  });

  test("encodes 20-byte touch event frame", () => {
    const f = encodeTouchEvent(0x11223344, 0x55667788, TouchAction.DOWN);
    assert.equal(f.length, 20);
    const dv = new DataView(f.buffer);
    assert.equal(dv.getUint16(2, true), Opcode.TOUCH_EVENT);
    assert.equal(dv.getUint32(4, true), 12);
    assert.equal(dv.getUint32(8, true), 0x11223344);
    assert.equal(dv.getUint32(12, true), 0x55667788);
    assert.equal(dv.getUint32(16, true), 1);
  });

  test("encodes 28-byte drag event frame", () => {
    const f = encodeDragEvent(0x10, 0x20, 1, 0x510, 0x4c);
    assert.equal(f.length, 28);
    const dv = new DataView(f.buffer);
    assert.equal(dv.getUint16(2, true), Opcode.DRAG_EVENT);
    assert.equal(dv.getUint32(4, true), 20);
    assert.equal(dv.getUint32(8, true), 0x10);
    assert.equal(dv.getUint32(12, true), 0x20);
    assert.equal(dv.getUint32(16, true), 1);
    assert.equal(dv.getUint32(20, true), 0x510);
    assert.equal(dv.getUint32(24, true), 0x4c);
  });

  test("encodes 20-byte text input request frame (0x4ef0)", () => {
    const f = encodeTextInputRequest(0x3b6ec8);
    assert.equal(f.length, 20);
    const dv = new DataView(f.buffer);
    assert.equal(dv.getUint16(2, true), Opcode.TEXT_INPUT_REQUEST);
    assert.equal(dv.getUint32(4, true), 12);
    assert.equal(dv.getUint32(8, true), 0x3b6ec8);
    assert.equal(dv.getUint32(12, true), 0);
    assert.equal(dv.getUint32(16, true), 0);
  });
});

describe("UDP discovery", () => {
  test("encodes viewer and extended queries", () => {
    const qv = encodeDiscoveryQuery("viewer");
    const qe = encodeDiscoveryQuery("extended");
    assert.equal(new DataView(qv.buffer).getUint32(0, true), DISCOVERY_QUERY_VIEWER);
    assert.equal(new DataView(qe.buffer).getUint32(0, true), DISCOVERY_QUERY_EXTENDED);
  });

  test("parses synthetic 40-byte viewer reply", () => {
    const buf = new Uint8Array(40);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, DISCOVERY_REPLY_VIEWER, true);
    buf.set([192, 0, 2, 10], 4);
    dv.setUint16(8, 2198, true);
    dv.setUint16(10, 0x4001, true);
    buf.set(new TextEncoder().encode("LAB-CTRL-01"), 12);

    assert.deepEqual(parseDiscoveryReply(buf), {
      kind: "viewer",
      ip: "192.0.2.10",
      port: 2198,
      flags: 0x4001,
      name: "LAB-CTRL-01",
    });
  });

  test("parses synthetic 180-byte extended reply", () => {
    const buf = new Uint8Array(180);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, DISCOVERY_REPLY_EXTENDED, true);
    buf.set([192, 0, 2, 10], 4);
    dv.setUint32(8, 0x40082000, true);
    buf.set(new TextEncoder().encode("LAB-CTRL-01"), 12);
    buf.set(new TextEncoder().encode("F8572EXXXXXX"), 40);

    assert.deepEqual(parseDiscoveryReply(buf), {
      kind: "extended",
      ip: "192.0.2.10",
      port: 2198,
      flags: 0x40082000,
      name: "LAB-CTRL-01",
      mac: "F8572EXXXXXX",
    });
  });
});

describe("Layout, bounds, animation, asset, and style decoders", () => {
  test("decodes 7-byte label style tail", () => {
    const style = decodeLabelStyle(new Uint8Array([0x2a, 0x2a, 0x2a, 0x47, 0x12, 0x01, 0x02]));
    assert.equal(style.r, 0x2a);
    assert.equal(style.g, 0x2a);
    assert.equal(style.b, 0x2a);
    assert.equal(style.fontSize, 71);
    assert.equal(style.styleByte, 0x12);
    assert.equal(style.effectFlag, 1);
    assert.equal(style.effectParam, 2);
  });

  test("decodes 0x4e93 ATTACH_CHILD batch", () => {
    const buf = new Uint8Array(16);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x100, true);
    dv.setUint32(4, 0x200, true);
    dv.setUint32(8, 0x100, true);
    dv.setUint32(12, 0x300, true);
    assert.deepEqual(parseAttachChildPayload(buf, 1), [
      { parentHandle: 0x100, childHandle: 0x200 },
      { parentHandle: 0x100, childHandle: 0x300 },
    ]);
  });

  test("decodes 0x4e96/0x4e97 bounds updates with signed -1 unchanged", () => {
    const buf = new Uint8Array(20);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x2b2068, true);
    dv.setInt32(4, 0, true);
    dv.setInt32(8, 1248, true);
    dv.setInt32(12, 1912, true);
    dv.setInt32(16, -1, true);
    assert.deepEqual(parseBoundsUpdatePayload(buf, 0), [
      { handle: 0x2b2068, x: 0, y: 1248, w: 1912, h: -1 },
    ]);
  });

  test("decodes 0x4e98 STATE_ANIMATION entries including flag mode", () => {
    const buf = new Uint8Array(32);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x35dc58, true);
    dv.setUint32(4, StateAnimationMode.VISIBILITY, true);
    dv.setUint32(8, 0, true);
    dv.setUint32(12, 500, true);
    dv.setUint32(16, 0x35dc58, true);
    dv.setUint32(20, StateAnimationMode.FLAG, true);
    dv.setUint32(24, 1, true);
    dv.setUint32(28, 0, true);
    assert.deepEqual(parseStateAnimationPayload(buf, 1), [
      { handle: 0x35dc58, mode: 4, value: 0, durationMs: 500 },
      { handle: 0x35dc58, mode: 0x00200000, value: 1, durationMs: 0 },
    ]);
  });

  test("decodes 0x4e99/0x4e9a 12B + N*40B layout batch", () => {
    const buf = new Uint8Array(52);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x10, true);
    dv.setUint32(4, 0x00060000, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 1, true);
    dv.setUint32(16, 0, true);
    dv.setUint32(20, 0x20, true);
    dv.setUint32(24, 0x30, true);
    dv.setInt32(28, -2940, true);
    dv.setInt32(32, 0, true);
    dv.setInt32(36, 2940, true);
    dv.setInt32(40, 1872, true);
    dv.setUint32(44, 0xff, true);
    dv.setUint32(48, 0xff, true);
    const batch = parseLayoutBatchPayload(buf);
    assert.equal(batch.targetHandle, 0x10);
    assert.equal(batch.flags, 0x00060000);
    assert.equal(batch.itemCount, 1);
    assert.equal(batch.leftoverBytes, 0);
    assert.equal(batch.entries[0]!.action, LayoutBatchAction.SHOW);
    assert.equal(batch.entries[0]!.x, -2940);
    assert.equal(batch.entries[0]!.w, 2940);
  });

  test("decodes 25-byte gradient payload (6xRGBA + direction)", () => {
    const buf = new Uint8Array(25);
    buf.set([0xe6, 0xe6, 0xe6, 0xff], 0);
    buf.set([0x80, 0x80, 0x80, 0xff], 20);
    buf[24] = 0x01;
    const g = parseGradientPayload(buf);
    assert.equal(g.stops.length, 6);
    assert.deepEqual(g.stops[0], { r: 0xe6, g: 0xe6, b: 0xe6, a: 0xff });
    assert.deepEqual(g.stops[5], { r: 0x80, g: 0x80, b: 0x80, a: 0xff });
    assert.equal(g.direction, 0x01);
  });

  test("decodes 0x4e9d asset response header", () => {
    const buf = new Uint8Array(16);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x3b63a0, true);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, 4, true);
    buf.set([0xff, 0xd8, 0xff, 0xe0], 12);
    const res = parseAssetResponsePayload(buf);
    assert.equal(res.handle, 0x3b63a0);
    assert.equal(res.assetType, 2);
    assert.equal(res.size, 4);
    assert.deepEqual(res.data, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  });

  test("decodes 0x4ea8 sizing batch and 0x4ec8 timer progress", () => {
    const sz = new Uint8Array(20);
    const sdv = new DataView(sz.buffer);
    sdv.setUint32(0, 0x44, true);
    sdv.setUint32(8, 0x01, true);
    sdv.setInt32(12, 400, true);
    sdv.setInt32(16, 120, true);
    assert.deepEqual(parseSizingBatchPayload(sz, 0), [
      { handle: 0x44, reserved: 0, flags: 1, w: 400, h: 120 },
    ]);

    const tm = new Uint8Array(12);
    const tdv = new DataView(tm.buffer);
    tdv.setUint32(0, 0x55, true);
    tdv.setUint16(8, 2000, true);
    tdv.setUint16(10, 2000, true);
    assert.deepEqual(parseTimerProgressPayload(tm), {
      handle: 0x55,
      reserved: 0,
      value1: 2000,
      value2: 2000,
    });
  });
});
