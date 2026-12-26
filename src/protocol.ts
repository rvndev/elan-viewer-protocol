export const DEFAULT_VIEWER_PORT = 2198;
export const DEFAULT_DISCOVERY_PORT = 444;
export const DEFAULT_SCHEMA_VERSION = 1105;
/** Headless capability mask (skips optional 0x4ec7 asset bundles / 0x4ecd theme table). */
export const DEFAULT_CAPABILITIES = 0;
/** Capability bitmask observed from the official mobile viewer app. */
export const MOBILE_APP_CAPABILITIES = 0x1f7fecff;
export const DEFAULT_FEATURE_FLAGS = 0x03fe;
/** Upper bound on incoming TCP frame payload length (16 MiB) to guard against bogus lengths. */
export const MAX_FRAME_PAYLOAD_SIZE = 16 * 1024 * 1024;

export const CONNECT_BANNER = "CONNECTSERVERHOST\r\n\r\n";
export const CONNECT_BANNER_BYTES = new TextEncoder().encode(CONNECT_BANNER);

export const FRAME_HEADER_SIZE = 8;

export const DISCOVERY_QUERY_VIEWER = 0x00000001;
export const DISCOVERY_REPLY_VIEWER = 0x00000002;
export const DISCOVERY_QUERY_EXTENDED = 0x00004847; // "GH"
export const DISCOVERY_REPLY_EXTENDED = 0x00004848; // "HH"

export const Opcode = {
  // HomeLogic / ScreenLogic session layer
  CHALLENGE_QUERY: 0x000e,
  CHALLENGE_ANSWER: 0x000f,
  PING: 0x0010,
  PONG: 0x0011,
  LOGIN: 0x001b,
  LOGIN_ANSWER: 0x001c,

  // Remote-UI engine (0x4eXX)
  VIEWER_REGISTER: 0x4e20,
  VIEWER_ACK: 0x4e21,
  STYLE_OR_RESOURCE: 0x4e8e,
  UI_READY: 0x4e90,
  ROOT_WINDOW: 0x4e91,
  UI_TREE: 0x4e92,
  ATTACH_CHILD: 0x4e93,
  SESSION_STATE: 0x4e94,
  LABEL_OR_ICON_UPDATE: 0x4e95,
  BOUNDS_UPDATE: 0x4e96,
  BATCH_BOUNDS_UPDATE: 0x4e97,
  STATE_ANIMATION: 0x4e98,
  BATCH_LAYOUT: 0x4e99,
  BATCH_CHILD_LAYOUT: 0x4e9a,
  COMMIT_CONTAINER: 0x4e9c,
  ASSET_RESPONSE: 0x4e9d,
  MODAL_DIALOG: 0x4ea3,
  TEXT_INPUT_DIALOG: 0x4ea4,
  EMPTY_A5: 0x4ea5,
  BATCH_SIZING: 0x4ea8,
  DEVICE_INFO: 0x4ebc,
  LAYOUT_METRICS: 0x4ec1,
  CONFIG_METRICS: 0x4ec2,
  ASSET_CACHE_PROBE: 0x4ec6,
  ASSET_CACHE_PROBE_ALT: 0x4ec7,
  TIMER_PROGRESS: 0x4ec8,
  THEME_TABLE: 0x4ecd,
  EMPTY_CF: 0x4ecf,
  TOUCH_EVENT: 0x4ee9,
  ASSET_REQUEST: 0x4eeb,
  DRAG_EVENT: 0x4eec,
  TEXT_INPUT_REQUEST: 0x4ef0,
} as const;

export type OpcodeValue = (typeof Opcode)[keyof typeof Opcode];

const OPCODE_NAMES = new Map<number, string>(
  Object.entries(Opcode).map(([name, value]) => [value, name]),
);

export function opcodeName(opcode: number): string {
  return OPCODE_NAMES.get(opcode) ?? `0x${opcode.toString(16).padStart(4, "0")}`;
}

export interface Frame {
  /** Sequence number (handshake) or batch count prefix (item_count = flags + 1). */
  flags: number;
  /** 16-bit base opcode (little-endian on the wire). */
  opcode: number;
  /** Raw payload bytes. */
  payload: Uint8Array;
}

export function encodeFrame(
  flags: number,
  opcode: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(FRAME_HEADER_SIZE + payload.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint16(0, flags & 0xffff, true);
  view.setUint16(2, opcode & 0xffff, true);
  view.setUint32(4, payload.length, true);
  out.set(payload, FRAME_HEADER_SIZE);
  return out;
}

/**
 * Streaming TCP frame decoder for HomeLogic / ELAN Viewer frames.
 * Handles arbitrary chunk boundaries and coalesced packets.
 */
export class FrameDecoder {
  private buffer = new Uint8Array(0);
  private readonly maxPayloadSize: number;

  constructor(maxPayloadSize = MAX_FRAME_PAYLOAD_SIZE) {
    this.maxPayloadSize = maxPayloadSize;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  push(chunk: Uint8Array): Frame[] {
    if (chunk.length === 0) return [];
    if (this.buffer.length === 0) {
      this.buffer = chunk.slice();
    } else {
      const merged = new Uint8Array(this.buffer.length + chunk.length);
      merged.set(this.buffer, 0);
      merged.set(chunk, this.buffer.length);
      this.buffer = merged;
    }

    const frames: Frame[] = [];
    let offset = 0;

    while (this.buffer.length - offset >= FRAME_HEADER_SIZE) {
      const view = new DataView(
        this.buffer.buffer,
        this.buffer.byteOffset + offset,
        FRAME_HEADER_SIZE,
      );
      const flags = view.getUint16(0, true);
      const opcode = view.getUint16(2, true);
      const payloadLen = view.getUint32(4, true);

      if (payloadLen > this.maxPayloadSize) {
        throw new Error(
          `Frame payload length ${payloadLen} exceeds maximum ${this.maxPayloadSize} (opcode=0x${opcode.toString(16).padStart(4, "0")})`,
        );
      }

      if (this.buffer.length - offset - FRAME_HEADER_SIZE < payloadLen) {
        break;
      }

      const start = offset + FRAME_HEADER_SIZE;
      const payload = this.buffer.slice(start, start + payloadLen);
      frames.push({ flags, opcode, payload });
      offset = start + payloadLen;
    }

    if (offset > 0) {
      this.buffer = this.buffer.slice(offset);
    }

    return frames;
  }

  get bufferedBytes(): number {
    return this.buffer.length;
  }
}

/** Rounds a non-negative byte length up to a 4-byte boundary without signed Int32 overflow. */
export function align4(len: number): number {
  if (!Number.isSafeInteger(len) || len < 0) {
    throw new Error(`Invalid length for 4-byte alignment: ${len}`);
  }
  const rem = len % 4;
  return rem === 0 ? len : len + (4 - rem);
}

/** Encodes a 4-byte-aligned HomeLogic slString (u32 LE len + UTF-8 + pad). */
export function encodeSlString(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  const paddedLen = align4(bytes.length);
  const out = new Uint8Array(4 + paddedLen);
  new DataView(out.buffer).setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  return out;
}

export function decodeSlString(
  data: Uint8Array,
  offset = 0,
): { value: string; nextOffset: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (offset + 4 > data.length) {
    throw new Error(`Truncated slString length at offset ${offset}`);
  }
  const len = view.getUint32(offset, true);
  const paddedLen = align4(len);
  const end = offset + 4 + paddedLen;
  if (end > data.length) {
    throw new Error(`Truncated slString body (len=${len}) at offset ${offset}`);
  }
  const value = new TextDecoder().decode(data.subarray(offset + 4, offset + 4 + len));
  return { value, nextOffset: end };
}

/**
 * Encodes a UI label string (bit 31 = 1 for UTF-16LE, 0 for UTF-8/ASCII),
 * padded to a 4-byte boundary.
 */
export function encodeUiString(value: string, utf16 = false): Uint8Array {
  let raw: Uint8Array;
  let flag = 0;
  if (utf16) {
    flag = 0x80000000;
    raw = new Uint8Array(value.length * 2);
    const dv = new DataView(raw.buffer);
    for (let i = 0; i < value.length; i++) {
      dv.setUint16(i * 2, value.charCodeAt(i), true);
    }
  } else {
    raw = new TextEncoder().encode(value);
  }
  const paddedLen = align4(raw.length);
  const out = new Uint8Array(4 + paddedLen);
  new DataView(out.buffer).setUint32(0, (raw.length | flag) >>> 0, true);
  out.set(raw, 4);
  return out;
}

export function decodeUiString(
  data: Uint8Array,
  offset = 0,
): { value: string; isUtf16: boolean; nextOffset: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (offset + 4 > data.length) {
    throw new Error(`Truncated UI string length at offset ${offset}`);
  }
  const rawLen = view.getUint32(offset, true);
  const isUtf16 = (rawLen & 0x80000000) !== 0;
  const byteLen = rawLen & 0x7fffffff;
  const paddedLen = align4(byteLen);
  const end = offset + 4 + paddedLen;
  if (end > data.length) {
    throw new Error(`Truncated UI string body (len=${byteLen}) at offset ${offset}`);
  }
  const slice = data.subarray(offset + 4, offset + 4 + byteLen);
  const value = isUtf16
    ? new TextDecoder("utf-16le").decode(slice)
    : new TextDecoder("utf-8").decode(slice);
  return { value, isUtf16, nextOffset: end };
}

export interface LoginOptions {
  schemaVersion?: number;
  connectionType?: number;
  clientName?: string;
  passwordDigest?: Uint8Array;
  processId?: number;
}

export function encodeLoginPayload(opts: LoginOptions = {}): Uint8Array {
  const schemaVersion = opts.schemaVersion ?? DEFAULT_SCHEMA_VERSION;
  const connectionType = opts.connectionType ?? 0;
  const clientName = encodeSlString(opts.clientName ?? "elan-viewer-ts/0.1");
  const digest = opts.passwordDigest ?? new Uint8Array(16);
  if (digest.length !== 16) {
    throw new Error(`passwordDigest must be exactly 16 bytes (got ${digest.length})`);
  }
  const processId = opts.processId ?? 2;

  const out = new Uint8Array(8 + clientName.length + 16 + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, schemaVersion, true);
  view.setUint32(4, connectionType, true);
  out.set(clientName, 8);
  out.set(digest, 8 + clientName.length);
  view.setUint32(8 + clientName.length + 16, processId, true);
  return out;
}

export interface ViewerRegisterOptions {
  capabilities?: number;
  landscapeWidth?: number;
  landscapeHeight?: number;
  portraitWidth?: number;
  portraitHeight?: number;
  dpiX?: number;
  dpiY?: number;
  featureFlags?: number;
}

/**
 * Builds the 60-byte (15 × u32 LE) VIEWER_REGISTER (0x4e20) payload.
 * Never send an empty 0x4e20 payload — some firmware restarts the viewer daemon.
 */
export function encodeViewerRegisterPayload(opts: ViewerRegisterOptions = {}): Uint8Array {
  const out = new Uint8Array(60);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0, true);
  view.setUint32(4, opts.capabilities ?? DEFAULT_CAPABILITIES, true);
  view.setUint32(8, opts.landscapeWidth ?? 1280, true);
  view.setUint32(12, opts.landscapeHeight ?? 720, true);
  view.setUint32(16, opts.portraitWidth ?? 720, true);
  view.setUint32(20, opts.portraitHeight ?? 1280, true);
  view.setUint32(24, 0, true);
  view.setUint32(28, 0, true);
  view.setUint32(32, opts.dpiX ?? 160, true);
  view.setUint32(36, opts.dpiY ?? 160, true);
  view.setUint32(40, 0, true);
  view.setUint32(44, 0, true);
  view.setUint32(48, opts.featureFlags ?? DEFAULT_FEATURE_FLAGS, true);
  view.setUint32(52, 0, true);
  view.setUint32(56, 0, true);
  return out;
}

export const TouchAction = {
  UP: 0,
  DOWN: 1,
  ALT: 2,
} as const;

export type TouchActionValue = (typeof TouchAction)[keyof typeof TouchAction];

export function encodeTouchEvent(
  parentHandle: number,
  controlHandle: number,
  action: TouchActionValue,
): Uint8Array {
  const payload = new Uint8Array(12);
  const view = new DataView(payload.buffer);
  view.setUint32(0, parentHandle >>> 0, true);
  view.setUint32(4, controlHandle >>> 0, true);
  view.setUint32(8, action >>> 0, true);
  return encodeFrame(0, Opcode.TOUCH_EVENT, payload);
}

export function encodeDragEvent(
  parentHandle: number,
  nodeHandle: number,
  state: number,
  x: number,
  y: number,
): Uint8Array {
  const payload = new Uint8Array(20);
  const view = new DataView(payload.buffer);
  view.setUint32(0, parentHandle >>> 0, true);
  view.setUint32(4, nodeHandle >>> 0, true);
  view.setUint32(8, state >>> 0, true);
  view.setUint32(12, x >>> 0, true);
  view.setUint32(16, y >>> 0, true);
  return encodeFrame(0, Opcode.DRAG_EVENT, payload);
}

export interface DiscoveryResult {
  kind: "viewer" | "extended";
  ip: string;
  sourceIp?: string;
  port: number;
  flags: number;
  name: string;
  mac?: string;
}

export function encodeDiscoveryQuery(kind: "viewer" | "extended" = "viewer"): Uint8Array {
  const out = new Uint8Array(8);
  const magic = kind === "viewer" ? DISCOVERY_QUERY_VIEWER : DISCOVERY_QUERY_EXTENDED;
  new DataView(out.buffer).setUint32(0, magic, true);
  return out;
}

function readCString(data: Uint8Array, offset: number, maxLen: number): string {
  const end = Math.min(data.length, offset + maxLen);
  let nul = offset;
  while (nul < end && data[nul] !== 0) nul++;
  return new TextDecoder("ascii").decode(data.subarray(offset, nul));
}

export function parseDiscoveryReply(data: Uint8Array): DiscoveryResult | null {
  if (data.length < 12) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const magic = view.getUint32(0, true);
  const ip = `${data[4]}.${data[5]}.${data[6]}.${data[7]}`;

  if (magic === DISCOVERY_REPLY_VIEWER && data.length >= 40) {
    return {
      kind: "viewer",
      ip,
      port: view.getUint16(8, true),
      flags: view.getUint16(10, true),
      name: readCString(data, 12, 28),
    };
  }

  if (magic === DISCOVERY_REPLY_EXTENDED && data.length >= 180) {
    return {
      kind: "extended",
      ip,
      port: DEFAULT_VIEWER_PORT,
      flags: view.getUint32(8, true),
      name: readCString(data, 12, 28),
      mac: readCString(data, 40, 140),
    };
  }

  return null;
}

export interface LabelStyle {
  r: number;
  g: number;
  b: number;
  /** Font size / scale hint (observed: 57, 59, 71, 77, 83, 151, 157 at 2940x1872). */
  fontSize: number;
  /** Alignment / weight / style byte (observed: 0x03, 0x11, 0x12). */
  styleByte: number;
  /** Effect/shadow toggle or flag (observed: 0x00, 0x01). */
  effectFlag: number;
  /** Effect parameter (observed: 0x00, 0x01, 0x02, 0x04). */
  effectParam: number;
  raw: Uint8Array;
}

export function decodeLabelStyle(data: Uint8Array, offset = 0): LabelStyle {
  if (offset + 7 > data.length) {
    throw new Error(`Truncated 7-byte label style at offset ${offset}`);
  }
  const raw = data.slice(offset, offset + 7);
  return {
    r: raw[0]!,
    g: raw[1]!,
    b: raw[2]!,
    fontSize: raw[3]!,
    styleByte: raw[4]!,
    effectFlag: raw[5]!,
    effectParam: raw[6]!,
    raw,
  };
}

export interface AttachChildEntry {
  parentHandle: number;
  childHandle: number;
}

/**
 * Parses a 0x4e93 (ATTACH_CHILD) frame payload.
 * Entry count is `countPrefix + 1`; each entry is 8 bytes (parent_h, child_h).
 */
export function parseAttachChildPayload(
  payload: Uint8Array,
  countPrefix = 0,
): AttachChildEntry[] {
  const expected = countPrefix + 1;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entries: AttachChildEntry[] = [];
  for (let i = 0; i < expected && (i + 1) * 8 <= payload.length; i++) {
    entries.push({
      parentHandle: view.getUint32(i * 8, true),
      childHandle: view.getUint32(i * 8 + 4, true),
    });
  }
  return entries;
}

export interface BoundsUpdateEntry {
  handle: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Parses a 0x4e96 (BOUNDS_UPDATE) or 0x4e97 (BATCH_BOUNDS_UPDATE) payload.
 * Each entry is 20 bytes: handle (u32 LE) + x, y, w, h (i32 LE).
 * Note: -1 (0xffffffff) indicates an unchanged/auto dimension.
 */
export function parseBoundsUpdatePayload(
  payload: Uint8Array,
  countPrefix = 0,
): BoundsUpdateEntry[] {
  const expected = countPrefix + 1;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entries: BoundsUpdateEntry[] = [];
  for (let i = 0; i < expected && (i + 1) * 20 <= payload.length; i++) {
    const off = i * 20;
    entries.push({
      handle: view.getUint32(off, true),
      x: view.getInt32(off + 4, true),
      y: view.getInt32(off + 8, true),
      w: view.getInt32(off + 12, true),
      h: view.getInt32(off + 16, true),
    });
  }
  return entries;
}

export function encodeTextInputRequest(
  controlHandle: number,
  arg1 = 0,
  arg2 = 0,
): Uint8Array {
  const payload = new Uint8Array(12);
  const view = new DataView(payload.buffer);
  view.setUint32(0, controlHandle >>> 0, true);
  view.setUint32(4, arg1 >>> 0, true);
  view.setUint32(8, arg2 >>> 0, true);
  return encodeFrame(0, Opcode.TEXT_INPUT_REQUEST, payload);
}

export interface AssetResponseHeader {
  handle: number;
  /** Asset type (observed: 2 = JPEG). */
  assetType: number;
  size: number;
  data: Uint8Array;
}

/**
 * Parses a 0x4e9d (ASSET_RESPONSE) frame payload: <handle, assetType, size> + raw image bytes.
 */
export function parseAssetResponsePayload(payload: Uint8Array): AssetResponseHeader {
  if (payload.length < 12) {
    throw new Error(`Asset response payload too short (${payload.length} bytes)`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const handle = view.getUint32(0, true);
  const assetType = view.getUint32(4, true);
  const size = view.getUint32(8, true);
  return {
    handle,
    assetType,
    size,
    data: payload.subarray(12, Math.min(payload.length, 12 + size)),
  };
}

export const StateAnimationMode = {
  /** Alpha fade (value = 0..255, duration_ms = 0/250/300/500). */
  ALPHA: 1,
  /** State/visibility transition (value = 0/1, duration_ms = 250). */
  STATE: 2,
  /** Show/hide/enable (value = 0/1, duration_ms = 1/500). */
  VISIBILITY: 4,
  /** Boolean flag toggle (value = 0/1, duration_ms = 0). */
  FLAG: 0x00200000,
} as const;

export interface StateAnimationEntry {
  handle: number;
  mode: number;
  value: number;
  durationMs: number;
}

/**
 * Parses a 0x4e98 (STATE_ANIMATION) fade / visibility / state animation payload.
 * Each entry is 16 bytes: handle, mode, value, duration_ms (u32 LE).
 */
export function parseStateAnimationPayload(
  payload: Uint8Array,
  countPrefix = 0,
): StateAnimationEntry[] {
  const expected = countPrefix + 1;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entries: StateAnimationEntry[] = [];
  for (let i = 0; i < expected && (i + 1) * 16 <= payload.length; i++) {
    const off = i * 16;
    entries.push({
      handle: view.getUint32(off, true),
      mode: view.getUint32(off + 4, true),
      value: view.getUint32(off + 8, true),
      durationMs: view.getUint32(off + 12, true),
    });
  }
  return entries;
}

export const LayoutBatchAction = {
  /** Show / place / resize (non-zero rect, opacity 0xff/0xff). */
  SHOW: 1,
  /** Hide / fade (rect 0, opacity 0x00/0x32/0x80/0xff). */
  HIDE: 2,
  /** State / update flag (rect 0, f8=2, f9=1). */
  STATE: 4,
  /** Node reference / scroll / attach (f8 == nodeHandle, f9=0). */
  REF: 0x1000,
} as const;

export interface GradientStop {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface GradientSpec {
  stops: GradientStop[];
  /** Direction / style byte (observed: 0x01, 0x4b). */
  direction: number;
}

/**
 * Parses a 25-byte ctrl_type 0x14 (gradient) payload: 6 × RGBA stops + 1 B direction.
 */
export function parseGradientPayload(data: Uint8Array, offset = 0): GradientSpec {
  if (offset + 25 > data.length) {
    throw new Error(`Truncated 25-byte gradient payload at offset ${offset}`);
  }
  const stops: GradientStop[] = [];
  for (let i = 0; i < 6; i++) {
    const o = offset + i * 4;
    stops.push({
      r: data[o]!,
      g: data[o + 1]!,
      b: data[o + 2]!,
      a: data[o + 3]!,
    });
  }
  return { stops, direction: data[offset + 24]! };
}

export interface LayoutBatchEntry {
  action: number;
  /** Unidentified 32-bit field at offset +4 (observed: 0, 2). */
  param0: number;
  parentHandle: number;
  nodeHandle: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Opacity (0x00/0x32/0x80/0xff), flag (2), or node_id when action=0x1000. */
  f8: number;
  /** Opacity (0x00/0x32/0x80/0xff), flag (1), or 0. */
  f9: number;
}

export interface LayoutBatch {
  targetHandle: number;
  flags: number;
  itemCount: number;
  entries: LayoutBatchEntry[];
  leftoverBytes: number;
}

/**
 * Parses a 0x4e99 (BATCH_LAYOUT) or 0x4e9a (BATCH_CHILD_LAYOUT) payload.
 * Wire layout: 12-byte header (target_h, flags, item_count) + item_count × 40-byte entries.
 */
export function parseLayoutBatchPayload(payload: Uint8Array): LayoutBatch {
  if (payload.length < 12) {
    throw new Error(`Layout batch payload too short (${payload.length} bytes)`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const targetHandle = view.getUint32(0, true);
  const flags = view.getUint32(4, true);
  const itemCount = view.getUint32(8, true);
  const entries: LayoutBatchEntry[] = [];
  let off = 12;
  for (let i = 0; i < itemCount && off + 40 <= payload.length; i++) {
    entries.push({
      action: view.getUint32(off, true),
      param0: view.getUint32(off + 4, true),
      parentHandle: view.getUint32(off + 8, true),
      nodeHandle: view.getUint32(off + 12, true),
      x: view.getInt32(off + 16, true),
      y: view.getInt32(off + 20, true),
      w: view.getInt32(off + 24, true),
      h: view.getInt32(off + 28, true),
      f8: view.getUint32(off + 32, true),
      f9: view.getUint32(off + 36, true),
    });
    off += 40;
  }
  return {
    targetHandle,
    flags,
    itemCount,
    entries,
    leftoverBytes: payload.length - off,
  };
}

export interface SizingBatchEntry {
  handle: number;
  reserved: number;
  flags: number;
  w: number;
  h: number;
}

/**
 * Parses a 0x4ea8 (BATCH_SIZING) payload (20 bytes per entry).
 */
export function parseSizingBatchPayload(
  payload: Uint8Array,
  countPrefix = 0,
): SizingBatchEntry[] {
  const expected = countPrefix + 1;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entries: SizingBatchEntry[] = [];
  for (let i = 0; i < expected && (i + 1) * 20 <= payload.length; i++) {
    const off = i * 20;
    entries.push({
      handle: view.getUint32(off, true),
      reserved: view.getUint32(off + 4, true),
      flags: view.getUint32(off + 8, true),
      w: view.getInt32(off + 12, true),
      h: view.getInt32(off + 16, true),
    });
  }
  return entries;
}

export interface TimerProgress {
  handle: number;
  reserved: number;
  value1: number;
  value2: number;
}

/**
 * Parses a 0x4ec8 (TIMER_PROGRESS) 12-byte payload.
 */
export function parseTimerProgressPayload(payload: Uint8Array): TimerProgress {
  if (payload.length < 12) {
    throw new Error(`Timer progress payload too short (${payload.length} bytes)`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  return {
    handle: view.getUint32(0, true),
    reserved: view.getUint32(4, true),
    value1: view.getUint16(8, true),
    value2: view.getUint16(10, true),
  };
}

export function formatHexHandle(handle: number): string {
  return `0x${(handle >>> 0).toString(16).padStart(8, "0")}`;
}
