import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { encodeUiString, Opcode } from "../src/protocol.ts";
import {
  ControlType,
  parseLabelUpdatePayload,
  parseUiTreePayload,
  UiState,
} from "../src/ui-tree.ts";

function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeNode(
  handle: number,
  type: number,
  childCount: number,
  flags: number,
  body: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const hdr = new Uint8Array(28);
  const dv = new DataView(hdr.buffer);
  dv.setUint32(0, handle, true);
  dv.setUint8(4, type);
  dv.setUint8(5, childCount);
  dv.setUint16(6, flags, true);
  // landscape rect (0, 0, 400, 140)
  dv.setInt16(12, 400, true);
  dv.setInt16(14, 140, true);
  return concat([hdr, body]);
}

function u32(val: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, val >>> 0, true);
  return out;
}

describe("UI tree parser & state store", () => {
  test("parses synthetic zone card with all primary control types", () => {
    const labelPayload = concat([encodeUiString("Living Room", false), new Uint8Array(7)]);
    const statusPayload = concat([encodeUiString("Off", false), new Uint8Array(7)]);
    const btn3IconPayload = new Uint8Array(12); // flags & 0x6000 != 0 -> 3 u32s
    const bgBtnPayload = new Uint8Array(36);
    const gridPayload = new Uint8Array(48);

    const payload = concat([
      u32(0x1000), // parent handle
      makeNode(0x2000, ControlType.SCROLL_GRID, 1, 0, gridPayload),
      makeNode(0x2001, ControlType.CONTAINER, 3, 0x0ff0),
      makeNode(0x2002, ControlType.BUTTON, 1, 0x2ff0, btn3IconPayload),
      makeNode(0x2003, ControlType.LABEL, 0, 0, labelPayload),
      makeNode(0x2004, ControlType.LABEL, 0, 0, statusPayload),
      makeNode(0x2005, ControlType.BG_BUTTON, 0, 0x4ff0, bgBtnPayload),
    ]);

    const parsed = parseUiTreePayload(payload, 0);
    assert.equal(parsed.nodes.length, 6);
    assert.equal(parsed.bytesConsumed, payload.length);

    const state = new UiState();
    state.applyFrame({ flags: 0, opcode: Opcode.UI_TREE, payload });

    const cards = state.findZoneCards();
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.name, "Living Room");
    assert.equal(cards[0]!.status, "Off");
    assert.equal(cards[0]!.buttonHandle, 0x2002);

    const btn = state.findButtonByLabel("living room");
    assert.equal(btn?.parentHandle, 0x2001);
    assert.equal(btn?.controlHandle, 0x2002);

    // Apply UTF-16LE status update via *954e
    const updatePayload = concat([u32(0x2004), encodeUiString("Source 1", true), new Uint8Array(7)]);
    const parsedUpdates = parseLabelUpdatePayload(updatePayload, 0);
    assert.equal(parsedUpdates.length, 1);
    assert.equal(parsedUpdates[0]!.text, "Source 1");
    assert.equal(parsedUpdates[0]!.isUtf16, true);

    const res = state.applyFrame({
      flags: 0,
      opcode: Opcode.LABEL_OR_ICON_UPDATE,
      payload: updatePayload,
    });
    assert.equal(res.labelsUpdated, 1);
    assert.equal(state.findZoneCards()[0]!.status, "Source 1");

    // Apply 12-byte empty clear record via *954e
    const clearPayload = concat([u32(0x2004), u32(0), u32(0)]);
    const clearUpdates = parseLabelUpdatePayload(clearPayload, 0);
    assert.equal(clearUpdates.length, 1);
    assert.equal(clearUpdates[0]!.kind, "clear");
    state.applyFrame({
      flags: 0,
      opcode: Opcode.LABEL_OR_ICON_UPDATE,
      payload: clearPayload,
    });
    assert.equal(state.nodes.get(0x2004)?.text, "");
  });

  test("parses remaining observed control types and flags & 0x0004 header extension", () => {
    const extNode = concat([
      makeNode(1, ControlType.CONTAINER, 10, 0x0ff4),
    ]);
    // Insert 8-byte header extension right after 28-byte header
    const extBytes = new Uint8Array([0x84, 0x03, 0x84, 0x03, 0, 0, 0, 0]);
    const payload = concat([
      u32(0),
      extNode,
      extBytes,
      makeNode(2, ControlType.FILL, 0, 0, new Uint8Array(7)),
      makeNode(3, ControlType.IMAGE, 0, 0, u32(42)),
      makeNode(4, ControlType.SLOT, 0, 0, new Uint8Array(5)),
      makeNode(5, ControlType.BUTTON, 0, 0x0000, new Uint8Array(24)), // 6 u32 icon IDs
      makeNode(6, ControlType.SCROLL, 0, 0, new Uint8Array(4)),
      makeNode(7, ControlType.GRADIENT, 0, 0, new Uint8Array(25)),
      makeNode(8, ControlType.QUEUE_PANEL, 0, 0, new Uint8Array(9)),
      makeNode(9, ControlType.ICON_TRIO, 0, 0, new Uint8Array(12)),
      makeNode(10, ControlType.WRAPPER, 0, 0),
      makeNode(11, ControlType.MARKER, 0, 0),
    ]);

    const parsed = parseUiTreePayload(payload, 0);
    assert.equal(parsed.nodes.length, 11);
    assert.equal(parsed.bytesConsumed, payload.length);
  });

  test("applies ATTACH_CHILD and BOUNDS_UPDATE frames to live UiState", () => {
    const state = new UiState();
    const tree = concat([u32(0), makeNode(0x10, ControlType.CONTAINER, 0, 0)]);
    state.applyFrame({ flags: 0, opcode: Opcode.UI_TREE, payload: tree });

    // Attach new root 0x20 and child 0x10 -> 0x30
    const attach = new Uint8Array(16);
    const adv = new DataView(attach.buffer);
    adv.setUint32(0, 0, true);
    adv.setUint32(4, 0x20, true);
    adv.setUint32(8, 0x10, true);
    adv.setUint32(12, 0x30, true);
    const attachRes = state.applyFrame({
      flags: 1,
      opcode: Opcode.ATTACH_CHILD,
      payload: attach,
    });
    assert.equal(attachRes.treeUpdated, true);
    assert.ok(state.rootHandles.includes(0x20));
    assert.ok(state.nodes.get(0x10)?.children.includes(0x30));

    // Update bounds with h = -1 (unchanged)
    const bounds = new Uint8Array(20);
    const bdv = new DataView(bounds.buffer);
    bdv.setUint32(0, 0x10, true);
    bdv.setInt32(4, 10, true);
    bdv.setInt32(8, 20, true);
    bdv.setInt32(12, 300, true);
    bdv.setInt32(16, -1, true);
    const boundsRes = state.applyFrame({
      flags: 0,
      opcode: Opcode.BOUNDS_UPDATE,
      payload: bounds,
    });
    assert.equal(boundsRes.treeUpdated, true);
    assert.deepEqual(state.nodes.get(0x10)?.landscapeRect, {
      x: 10,
      y: 20,
      w: 300,
      h: 140,
    });
  });

  test("parses 28-byte icon sprite update even when iconIds[0] <= 20", () => {
    const buf = new Uint8Array(28);
    const dv = new DataView(buf.buffer);
    dv.setUint32(0, 0x2002, true);
    dv.setUint32(4, 0, true); // small icon ID (0)
    dv.setUint32(8, 5, true);
    dv.setUint32(12, 12, true);
    const updates = parseLabelUpdatePayload(buf, 0);
    assert.equal(updates.length, 1);
    assert.equal(updates[0]!.kind, "icons");
    assert.deepEqual(updates[0]!.iconIds, [0, 5, 12, 0, 0, 0]);
  });

  test("propagates ancestor visibility, handles 0x4e94 reset, and avoids stale reparent links", () => {
    const state = new UiState();
    const lbl = concat([encodeUiString("Mute", false), new Uint8Array(7)]);
    const tree = concat([
      u32(0),
      makeNode(0x100, ControlType.CONTAINER, 1, 0),
      makeNode(0x200, ControlType.BUTTON, 1, 0x2ff0, new Uint8Array(12)),
      makeNode(0x201, ControlType.LABEL, 0, 0, lbl),
      makeNode(0x300, ControlType.CONTAINER, 0, 0),
    ]);
    state.applyFrame({ flags: 1, opcode: Opcode.UI_TREE, payload: tree });
    assert.equal(state.getLabels({ visibleOnly: true }).length, 1);
    assert.ok(state.findButtonByLabel("Mute"));

    // Hide parent container 0x100 via 0x4e98 VISIBILITY=0
    const hide = new Uint8Array(16);
    const hdv = new DataView(hide.buffer);
    hdv.setUint32(0, 0x100, true);
    hdv.setUint32(4, 4, true); // VISIBILITY
    hdv.setUint32(8, 0, true);
    hdv.setUint32(12, 1, true);
    state.applyFrame({ flags: 0, opcode: Opcode.STATE_ANIMATION, payload: hide });

    assert.equal(state.isNodeVisible(0x201), false);
    assert.equal(state.getLabels({ visibleOnly: true }).length, 0);
    assert.equal(state.findButtonByLabel("Mute"), null);
    assert.deepEqual(state.findButtonsByLabel(""), []);
    assert.deepEqual(state.findButtonsByLabel("   "), []);

    // Show parent container 0x100 again
    hdv.setUint32(8, 1, true);
    state.applyFrame({ flags: 0, opcode: Opcode.STATE_ANIMATION, payload: hide });
    assert.equal(state.isNodeVisible(0x201), true);
    assert.ok(state.findButtonByLabel("Mute"));

    // Reparent 0x200 under 0x300 via ATTACH_CHILD, then replace 0x100: 0x200 must survive
    const attach = new Uint8Array(8);
    new DataView(attach.buffer).setUint32(0, 0x300, true);
    new DataView(attach.buffer).setUint32(4, 0x200, true);
    state.applyFrame({ flags: 0, opcode: Opcode.ATTACH_CHILD, payload: attach });
    assert.ok(!state.nodes.get(0x100)?.children.includes(0x200));

    const replace100 = concat([u32(0), makeNode(0x100, ControlType.CONTAINER, 0, 0)]);
    state.applyFrame({ flags: 0, opcode: Opcode.UI_TREE, payload: replace100 });
    assert.ok(state.nodes.has(0x200));
    assert.ok(state.nodes.has(0x201));

    // 0x4e94 resets state
    state.applyFrame({ flags: 0, opcode: Opcode.SESSION_STATE, payload: new Uint8Array(4) });
    assert.equal(state.nodes.size, 0);
    assert.equal(state.rootHandles.length, 0);
  });
});
