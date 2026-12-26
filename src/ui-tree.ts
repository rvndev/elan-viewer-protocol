import {
  decodeLabelStyle,
  decodeUiString,
  formatHexHandle,
  LayoutBatchAction,
  Opcode,
  parseAttachChildPayload,
  parseBoundsUpdatePayload,
  parseLayoutBatchPayload,
  parseStateAnimationPayload,
  StateAnimationMode,
  type Frame,
  type LabelStyle,
} from "./protocol.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const ControlType = {
  CONTAINER: 0x00,
  FILL: 0x01,
  IMAGE: 0x02,
  SLOT: 0x03,
  BUTTON: 0x04,
  SCROLL_GRID: 0x05,
  LABEL: 0x06,
  BG_BUTTON: 0x08,
  QUEUE_PANEL: 0x09,
  SCROLL: 0x0a,
  ICON_TRIO: 0x0c,
  WRAPPER: 0x0d,
  MARKER: 0x0f,
  GRADIENT: 0x14,
} as const;

export function controlTypeName(type: number): string {
  switch (type) {
    case ControlType.CONTAINER:
      return "container";
    case ControlType.FILL:
      return "fill";
    case ControlType.IMAGE:
      return "image";
    case ControlType.SLOT:
      return "slot";
    case ControlType.BUTTON:
      return "button";
    case ControlType.SCROLL_GRID:
      return "scroll_grid";
    case ControlType.LABEL:
      return "label";
    case ControlType.BG_BUTTON:
      return "bg_button";
    case ControlType.QUEUE_PANEL:
      return "queue_panel";
    case ControlType.SCROLL:
      return "scroll";
    case ControlType.ICON_TRIO:
      return "icon_trio";
    case ControlType.WRAPPER:
      return "wrapper";
    case ControlType.MARKER:
      return "marker";
    case ControlType.GRADIENT:
      return "gradient";
    default:
      return `type_0x${type.toString(16).padStart(2, "0")}`;
  }
}

export interface UiNode {
  handle: number;
  parentHandle: number;
  type: number;
  flags: number;
  landscapeRect: Rect;
  portraitRect: Rect;
  z: number;
  /** Unidentified 16-bit field at header offset +26 (layout/padding/state hint). */
  pflag: number;
  /** Visibility state tracked from 0x4e98 / 0x4e99 / 0x4e9a (default true). */
  visible: boolean;
  text?: string;
  isUtf16?: boolean;
  style?: LabelStyle;
  iconIds?: number[];
  children: number[];
}

export interface TreeParseResult {
  parentHandle: number;
  roots: UiNode[];
  nodes: UiNode[];
  bytesConsumed: number;
}

function readRect(view: DataView, offset: number): Rect {
  return {
    x: view.getInt16(offset, true),
    y: view.getInt16(offset + 2, true),
    w: view.getInt16(offset + 4, true),
    h: view.getInt16(offset + 6, true),
  };
}

function payloadLengthForType(
  data: Uint8Array,
  offset: number,
  type: number,
  flags: number,
): {
  nextOffset: number;
  text?: string;
  isUtf16?: boolean;
  style?: LabelStyle;
  iconIds?: number[];
} {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  switch (type) {
    case ControlType.CONTAINER:
      return { nextOffset: offset };
    case ControlType.FILL:
      return { nextOffset: offset + 7 };
    case ControlType.IMAGE: {
      const iconId = view.getUint32(offset, true);
      return { nextOffset: offset + 4, iconIds: [iconId] };
    }
    case ControlType.SLOT:
      return { nextOffset: offset + 5 };
    case ControlType.BUTTON: {
      const count = (flags & 0x6000) !== 0 ? 3 : 6;
      const iconIds: number[] = [];
      for (let i = 0; i < count; i++) {
        iconIds.push(view.getUint32(offset + i * 4, true));
      }
      return { nextOffset: offset + count * 4, iconIds };
    }
    case ControlType.SCROLL_GRID:
      return { nextOffset: offset + 48 };
    case ControlType.LABEL: {
      const decoded = decodeUiString(data, offset);
      const style = decodeLabelStyle(data, decoded.nextOffset);
      return {
        nextOffset: decoded.nextOffset + 7,
        text: decoded.value,
        isUtf16: decoded.isUtf16,
        style,
      };
    }
    case ControlType.BG_BUTTON:
      return { nextOffset: offset + 36 };
    case ControlType.QUEUE_PANEL:
      return { nextOffset: offset + 9 };
    case ControlType.SCROLL:
      return { nextOffset: offset + 4 };
    case ControlType.ICON_TRIO: {
      const iconIds = [
        view.getUint32(offset, true),
        view.getUint32(offset + 4, true),
        view.getUint32(offset + 8, true),
      ];
      return { nextOffset: offset + 12, iconIds };
    }
    case ControlType.WRAPPER:
    case ControlType.MARKER:
      return { nextOffset: offset };
    case ControlType.GRADIENT:
      return { nextOffset: offset + 25 };
    default:
      throw new Error(
        `Unknown UI control type 0x${type.toString(16).padStart(2, "0")} at offset ${offset}`,
      );
  }
}

/**
 * Recursively parses a 0x4e92 (UI_TREE) frame payload.
 */
export function parseUiTreePayload(
  payload: Uint8Array,
  countPrefix = 0,
): TreeParseResult {
  if (payload.length < 4) {
    throw new Error(`UI tree payload too short (${payload.length} bytes)`);
  }

  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const parentHandle = view.getUint32(0, true);
  let offset = 4;
  const allNodes: UiNode[] = [];
  const roots: UiNode[] = [];

  const readNode = (parent: number): UiNode => {
    if (offset + 28 > payload.length) {
      throw new Error(`Truncated UI node header at offset ${offset}`);
    }
    const handle = view.getUint32(offset, true);
    const type = view.getUint8(offset + 4);
    const childCount = view.getUint8(offset + 5);
    const flags = view.getUint16(offset + 6, true);
    const landscapeRect = readRect(view, offset + 8);
    const portraitRect = readRect(view, offset + 16);
    const z = view.getUint16(offset + 24, true);
    const pflag = view.getUint16(offset + 26, true);
    offset += 28;

    // When header flag bit 0x0004 is set, 8 extra bytes follow the 28-byte header
    if ((flags & 0x0004) !== 0) {
      if (offset + 8 > payload.length) {
        throw new Error(`Truncated 0x0004 header extension at offset ${offset}`);
      }
      offset += 8;
    }

    const extra = payloadLengthForType(payload, offset, type, flags);
    if (extra.nextOffset > payload.length) {
      throw new Error(
        `Truncated payload for ${controlTypeName(type)} (${formatHexHandle(handle)}) at offset ${offset}`,
      );
    }
    offset = extra.nextOffset;

    const node: UiNode = {
      handle,
      parentHandle: parent,
      type,
      flags,
      landscapeRect,
      portraitRect,
      z,
      pflag,
      visible: true,
      text: extra.text,
      isUtf16: extra.isUtf16,
      style: extra.style,
      iconIds: extra.iconIds,
      children: [],
    };
    allNodes.push(node);

    for (let i = 0; i < childCount; i++) {
      const child = readNode(handle);
      node.children.push(child.handle);
    }

    return node;
  };

  const expectedRoots = countPrefix + 1;
  for (let i = 0; i < expectedRoots && offset < payload.length; i++) {
    roots.push(readNode(parentHandle));
  }

  return { parentHandle, roots, nodes: allNodes, bytesConsumed: offset };
}

export interface LabelUpdate {
  handle: number;
  kind: "text" | "icons" | "clear";
  text?: string;
  isUtf16?: boolean;
  style?: LabelStyle;
  iconIds?: number[];
}

/**
 * Parses a 0x4e95 (LABEL_OR_ICON_UPDATE) text label or icon sprite update frame.
 */
export function parseLabelUpdatePayload(
  payload: Uint8Array,
  countPrefix = 0,
): LabelUpdate[] {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const updates: LabelUpdate[] = [];
  let offset = 0;
  const expected = countPrefix + 1;

  for (let i = 0; i < expected && offset + 8 <= payload.length; i++) {
    const handle = view.getUint32(offset, true);

    // Icon sprite form: single 28-byte record (handle + 6 × u32 resource IDs).
    // A standard text update with its 7-byte style tail is 15 + 4k bytes (odd), so len === 28 is icon data.
    if (expected === 1 && payload.length === 28 && offset === 0) {
      const iconIds: number[] = [];
      for (let k = 0; k < 6; k++) {
        iconIds.push(view.getUint32(4 + k * 4, true));
      }
      updates.push({ handle, kind: "icons", iconIds });
      offset = 28;
      break;
    }

    const rawLen = view.getUint32(offset + 4, true);
    const byteLen = rawLen & 0x7fffffff;
    if (byteLen === 0 && offset + 12 <= payload.length && expected === 1 && payload.length - offset === 12) {
      // Empty clear/reset record: <handle: u32, 0: u32, 0: u32> (no 7-byte style tail)
      updates.push({ handle, kind: "clear", text: "" });
      offset += 12;
      break;
    }

    try {
      const decoded = decodeUiString(payload, offset + 4);
      const style =
        decoded.nextOffset + 7 <= payload.length
          ? decodeLabelStyle(payload, decoded.nextOffset)
          : undefined;
      updates.push({
        handle,
        kind: "text",
        text: decoded.value,
        isUtf16: decoded.isUtf16,
        style,
      });
      // Advance past string + observed 7-byte style tail (if present)
      offset = Math.min(payload.length, decoded.nextOffset + 7);
    } catch {
      break;
    }
  }

  return updates;
}

export interface ZoneCardSummary {
  name: string;
  status: string;
  containerHandle: number;
  labelHandle: number;
  buttonHandle: number;
  statusHandle?: number;
  landscapeRect: Rect;
}

/**
 * Tracks the live session-scoped UI tree built from 0x4e92 / 0x4e95 frames.
 */
export class UiState {
  readonly nodes = new Map<number, UiNode>();
  rootHandles: number[] = [];
  rootWindowSize?: {
    landscape: { w: number; h: number };
    portrait: { w: number; h: number };
  };

  applyFrame(frame: Frame): { treeUpdated: boolean; labelsUpdated: number } {
    if (frame.opcode === Opcode.ROOT_WINDOW && frame.payload.length >= 28) {
      const view = new DataView(
        frame.payload.buffer,
        frame.payload.byteOffset,
        frame.payload.byteLength,
      );
      this.rootWindowSize = {
        landscape: { w: view.getUint16(16, true), h: view.getUint16(18, true) },
        portrait: { w: view.getUint16(24, true), h: view.getUint16(26, true) },
      };
      return { treeUpdated: true, labelsUpdated: 0 };
    }

    if (frame.opcode === Opcode.SESSION_STATE) {
      this.nodes.clear();
      this.rootHandles = [];
      return { treeUpdated: true, labelsUpdated: 0 };
    }

    if (frame.opcode === Opcode.UI_TREE) {
      const parsed = parseUiTreePayload(frame.payload, frame.flags);
      for (const node of parsed.nodes) {
        const existing = this.nodes.get(node.handle);
        if (existing) {
          this.removeSubtree(existing.handle, node.handle);
        }
        this.nodes.set(node.handle, node);
      }
      const parent = this.nodes.get(parsed.parentHandle);
      for (const root of parsed.roots) {
        if (parent) {
          if (!parent.children.includes(root.handle)) {
            parent.children.push(root.handle);
          }
        } else if (!this.rootHandles.includes(root.handle)) {
          this.rootHandles.push(root.handle);
        }
      }
      return { treeUpdated: true, labelsUpdated: 0 };
    }

    if (frame.opcode === Opcode.ATTACH_CHILD) {
      const entries = parseAttachChildPayload(frame.payload, frame.flags);
      let attached = false;
      for (const e of entries) {
        const child = this.nodes.get(e.childHandle);
        if (child && child.parentHandle !== e.parentHandle) {
          if (child.parentHandle === 0) {
            this.rootHandles = this.rootHandles.filter((h) => h !== e.childHandle);
          } else {
            const oldParent = this.nodes.get(child.parentHandle);
            if (oldParent) {
              oldParent.children = oldParent.children.filter((h) => h !== e.childHandle);
            }
          }
          child.parentHandle = e.parentHandle;
          attached = true;
        }
        if (e.parentHandle === 0) {
          if (!this.rootHandles.includes(e.childHandle)) {
            this.rootHandles.push(e.childHandle);
            attached = true;
          }
        } else {
          const parent = this.nodes.get(e.parentHandle);
          if (parent && !parent.children.includes(e.childHandle)) {
            parent.children.push(e.childHandle);
            attached = true;
          }
        }
      }
      return { treeUpdated: attached, labelsUpdated: 0 };
    }

    if (frame.opcode === Opcode.STATE_ANIMATION) {
      const entries = parseStateAnimationPayload(frame.payload, frame.flags);
      let updated = false;
      for (const e of entries) {
        const node = this.nodes.get(e.handle);
        if (!node) continue;
        if (e.mode === StateAnimationMode.VISIBILITY) {
          node.visible = e.value !== 0;
          updated = true;
        } else if (e.mode === StateAnimationMode.ALPHA) {
          node.visible = e.value > 0;
          updated = true;
        }
      }
      return { treeUpdated: updated, labelsUpdated: 0 };
    }

    if (
      frame.opcode === Opcode.BATCH_LAYOUT ||
      frame.opcode === Opcode.BATCH_CHILD_LAYOUT
    ) {
      const batch = parseLayoutBatchPayload(frame.payload);
      let updated = false;
      for (const e of batch.entries) {
        const node = this.nodes.get(e.nodeHandle);
        if (!node) continue;
        if (e.action === LayoutBatchAction.SHOW) {
          node.visible = true;
          node.landscapeRect = { x: e.x, y: e.y, w: e.w, h: e.h };
          updated = true;
        } else if (e.action === LayoutBatchAction.HIDE) {
          if (e.f8 === 0 && node.visible) {
            node.visible = false;
            updated = true;
          }
        }
      }
      return { treeUpdated: updated, labelsUpdated: 0 };
    }

    if (
      frame.opcode === Opcode.BOUNDS_UPDATE ||
      frame.opcode === Opcode.BATCH_BOUNDS_UPDATE
    ) {
      const entries = parseBoundsUpdatePayload(frame.payload, frame.flags);
      let updated = false;
      for (const e of entries) {
        const node = this.nodes.get(e.handle);
        if (!node) continue;
        if (e.x !== -1) node.landscapeRect.x = e.x;
        if (e.y !== -1) node.landscapeRect.y = e.y;
        if (e.w !== -1) node.landscapeRect.w = e.w;
        if (e.h !== -1) node.landscapeRect.h = e.h;
        updated = true;
      }
      return { treeUpdated: updated, labelsUpdated: 0 };
    }

    if (frame.opcode === Opcode.LABEL_OR_ICON_UPDATE) {
      const updates = parseLabelUpdatePayload(frame.payload, frame.flags);
      let applied = 0;
      for (const u of updates) {
        const node = this.nodes.get(u.handle);
        if (!node) continue;
        if (u.kind === "text" && u.text !== undefined) {
          node.text = u.text;
          node.isUtf16 = u.isUtf16;
          if (u.style) node.style = u.style;
          applied++;
        } else if (u.kind === "clear") {
          node.text = "";
          applied++;
        } else if (u.kind === "icons" && u.iconIds) {
          node.iconIds = u.iconIds;
          applied++;
        }
      }
      return { treeUpdated: false, labelsUpdated: applied };
    }

    return { treeUpdated: false, labelsUpdated: 0 };
  }

  private removeSubtree(
    handle: number,
    keepHandle?: number,
    visited = new Set<number>(),
  ): void {
    if (visited.has(handle)) return;
    visited.add(handle);
    const node = this.nodes.get(handle);
    if (!node) return;
    for (const ch of node.children) {
      if (ch !== keepHandle) {
        this.removeSubtree(ch, keepHandle, visited);
      }
    }
    if (handle !== keepHandle) {
      this.nodes.delete(handle);
    }
  }

  /** Returns true if the node and every known ancestor up to the root are visible. */
  isNodeVisible(handle: number): boolean {
    const visited = new Set<number>();
    let cur = this.nodes.get(handle);
    while (cur) {
      if (visited.has(cur.handle)) break;
      visited.add(cur.handle);
      if (!cur.visible) return false;
      cur = this.nodes.get(cur.parentHandle);
    }
    return true;
  }

  /** Returns all nodes that currently carry a non-empty text string. */
  getLabels(opts: { visibleOnly?: boolean } = {}): Array<{
    handle: number;
    parentHandle: number;
    text: string;
    visible: boolean;
  }> {
    const out: Array<{
      handle: number;
      parentHandle: number;
      text: string;
      visible: boolean;
    }> = [];
    for (const node of this.nodes.values()) {
      if (node.text === undefined || node.text.length === 0) continue;
      const visible = this.isNodeVisible(node.handle);
      if (opts.visibleOnly && !visible) continue;
      out.push({
        handle: node.handle,
        parentHandle: node.parentHandle,
        text: node.text,
        visible,
      });
    }
    return out;
  }

  /**
   * Finds all clickable ancestors (BUTTON / BG_BUTTON) containing a label
   * matching `text` (case-insensitive).
   */
  findButtonsByLabel(
    text: string,
    opts: { visibleOnly?: boolean } = {},
  ): Array<{ parentHandle: number; controlHandle: number; node: UiNode }> {
    const needle = text.trim().toLowerCase();
    if (needle.length === 0) return [];
    const matches: Array<{ parentHandle: number; controlHandle: number; node: UiNode }> = [];
    const seen = new Set<number>();
    for (const node of this.nodes.values()) {
      if (node.text?.trim().toLowerCase() !== needle) continue;
      if (opts.visibleOnly && !this.isNodeVisible(node.handle)) continue;
      const visited = new Set<number>();
      let cur: UiNode | undefined = node;
      while (cur) {
        if (visited.has(cur.handle)) break;
        visited.add(cur.handle);
        if (cur.type === ControlType.BUTTON || cur.type === ControlType.BG_BUTTON) {
          if ((!opts.visibleOnly || this.isNodeVisible(cur.handle)) && !seen.has(cur.handle)) {
            seen.add(cur.handle);
            matches.push({
              parentHandle: cur.parentHandle,
              controlHandle: cur.handle,
              node: cur,
            });
          }
          break;
        }
        cur = this.nodes.get(cur.parentHandle);
      }
    }
    return matches;
  }

  /**
   * Finds the nearest visible clickable ancestor (BUTTON / BG_BUTTON) containing a label
   * matching `text` (case-insensitive). Never falls back to hidden controls.
   */
  findButtonByLabel(text: string): { parentHandle: number; controlHandle: number; node: UiNode } | null {
    const visible = this.findButtonsByLabel(text, { visibleOnly: true });
    return visible[0] ?? null;
  }

  /** Collects zone overview cards when the Main Menu scroll_grid is loaded (MRA-664 heuristic). */
  findZoneCards(): ZoneCardSummary[] {
    const cards: ZoneCardSummary[] = [];
    for (const node of this.nodes.values()) {
      if (node.type !== ControlType.SCROLL_GRID) continue;
      for (const childHandle of node.children) {
        const card = this.nodes.get(childHandle);
        if (!card || card.type !== ControlType.CONTAINER) continue;
        const labels: UiNode[] = [];
        let button: UiNode | undefined;
        const visited = new Set<number>();
        const walk = (h: number) => {
          if (visited.has(h)) return;
          visited.add(h);
          const n = this.nodes.get(h);
          if (!n) return;
          if (n.type === ControlType.LABEL && n.text) labels.push(n);
          if (!button && n.type === ControlType.BUTTON) button = n;
          for (const ch of n.children) walk(ch);
        };
        walk(card.handle);
        if (labels.length >= 1 && button) {
          const nameLabel = labels[0]!;
          const statusLabel = labels[1];
          cards.push({
            name: nameLabel.text ?? "",
            status: statusLabel?.text ?? "",
            containerHandle: card.handle,
            labelHandle: nameLabel.handle,
            buttonHandle: button.handle,
            statusHandle: statusLabel?.handle,
            landscapeRect: card.landscapeRect,
          });
        }
      }
    }
    return cards;
  }

  /** Formats the live UI tree as indented text for debugging. */
  formatTree(): string {
    const lines: string[] = [];
    const seen = new Set<number>();

    const walk = (handle: number, depth: number) => {
      if (seen.has(handle)) return;
      const node = this.nodes.get(handle);
      if (!node) return;
      seen.add(handle);
      const pad = "  ".repeat(depth);
      const r = node.landscapeRect;
      const label = node.text !== undefined ? ` "${node.text}"` : "";
      lines.push(
        `${pad}${formatHexHandle(node.handle)} ${controlTypeName(node.type)} L=(${r.x},${r.y},${r.w},${r.h})${label}`,
      );
      for (const ch of node.children) walk(ch, depth + 1);
    };

    for (const root of this.rootHandles) {
      walk(root, 0);
    }
    return lines.join("\n");
  }
}
