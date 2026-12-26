import dgram from "node:dgram";
import net from "node:net";
import {
  CONNECT_BANNER_BYTES,
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_VIEWER_PORT,
  encodeDiscoveryQuery,
  encodeFrame,
  encodeLoginPayload,
  encodeTouchEvent,
  encodeViewerRegisterPayload,
  FrameDecoder,
  Opcode,
  parseDiscoveryReply,
  TouchAction,
  type DiscoveryResult,
  type Frame,
  type LoginOptions,
  type ViewerRegisterOptions,
} from "./protocol.ts";
import { UiState } from "./ui-tree.ts";

export interface ViewerClientOptions {
  host: string;
  port?: number;
  connectTimeoutMs?: number;
  /** Delay between touch DOWN and UP frames in ms (default 100ms). */
  tapHoldMs?: number;
  /** Minimum delay between consecutive taps in ms (default 150ms). */
  minTapGapMs?: number;
  login?: LoginOptions;
  register?: ViewerRegisterOptions;
  onFrame?: (frame: Frame) => void;
  onParseError?: (frame: Frame, err: unknown) => void;
}

const delay = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/**
 * Async TCP client for the Core Brands / ELAN Viewer protocol (TCP 2198).
 * By default uses capabilities=0 and omits 0x4eeb image fetches (~131 KB / 36 frames on connect).
 * All touch events are paced and serialized to avoid restarting the controller daemon.
 */
export class ViewerClient {
  readonly ui = new UiState();
  readonly host: string;
  readonly port: number;
  sessionToken?: number;
  challengeBytes?: Uint8Array;
  parseErrorCount = 0;

  private socket?: net.Socket;
  private readonly decoder = new FrameDecoder();
  private readonly frameWaiters: Array<{
    predicate: (frame: Frame) => boolean;
    resolve: (frame: Frame) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private readonly opts: ViewerClientOptions;
  private nextSeq = 1;
  private tapQueue: Promise<void> = Promise.resolve();
  private lastTapEndedAt = 0;
  private lastError?: Error;

  constructor(opts: ViewerClientOptions) {
    this.opts = opts;
    this.host = opts.host;
    this.port = opts.port ?? DEFAULT_VIEWER_PORT;
  }

  async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) {
      await this.close();
    }
    const timeoutMs = this.opts.connectTimeoutMs ?? 5000;
    this.decoder.reset();
    this.sessionToken = undefined;
    this.challengeBytes = undefined;
    this.lastError = undefined;
    this.nextSeq = 1;
    this.ui.nodes.clear();
    this.ui.rootHandles = [];

    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          sock.destroy(new Error(`Connect timeout after ${timeoutMs}ms`));
          reject(new Error(`Connect timeout after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      sock.on("connect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.socket = sock;
        resolve();
      });

      sock.on("error", (err: Error) => {
        this.lastError = err;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
          return;
        }
        this.rejectAllWaiters(err);
      });

      sock.on("data", (chunk: Buffer) => this.handleData(chunk));
      sock.on("close", () => {
        const err = this.lastError ?? new Error("Connection closed");
        this.rejectAllWaiters(err);
      });
    });

    try {
      this.writeRaw(CONNECT_BANNER_BYTES);

      // HomeLogic challenge (0x000e -> 0x000f)
      const challengeSeq = this.allocSeq();
      this.writeFrame(challengeSeq, Opcode.CHALLENGE_QUERY);
      const challengeReply = await this.waitForFrame(
        (f) => f.opcode === Opcode.CHALLENGE_ANSWER,
        timeoutMs,
      );
      this.challengeBytes = challengeReply.payload.slice();

      // HomeLogic login (0x001b -> 0x001c)
      const loginSeq = this.allocSeq();
      this.writeFrame(loginSeq, Opcode.LOGIN, encodeLoginPayload(this.opts.login));
      const loginReply = await this.waitForFrame(
        (f) => f.opcode === Opcode.LOGIN_ANSWER,
        timeoutMs,
      );
      if (loginReply.payload.length < 4) {
        throw new Error(`Invalid LOGIN_ANSWER length (${loginReply.payload.length})`);
      }
      const status = new DataView(
        loginReply.payload.buffer,
        loginReply.payload.byteOffset,
        loginReply.payload.byteLength,
      ).getUint32(0, true);
      if (status === 0) {
        throw new Error("Controller rejected LOGIN (status=0)");
      }
    } catch (err) {
      await this.close();
      throw err;
    }
  }

  async ping(seq?: number, timeoutMs = 3000): Promise<number> {
    const pingSeq = seq ?? this.allocSeq();
    const start = performance.now();
    this.writeFrame(pingSeq, Opcode.PING);
    await this.waitForFrame(
      (f) => f.opcode === Opcode.PONG && f.flags === pingSeq,
      timeoutMs,
    );
    return performance.now() - start;
  }

  async registerViewer(timeoutMs = 5000): Promise<{ sessionToken?: number }> {
    if (!this.socket || this.socket.destroyed) {
      throw new Error("Client is not connected");
    }
    const payload = encodeViewerRegisterPayload(this.opts.register);
    // Register both waiters before sending so coalesced TCP chunks cannot race.
    const ackPromise = this.waitForFrame((f) => f.opcode === Opcode.VIEWER_ACK, timeoutMs);
    const readyPromise = this.waitForFrame((f) => f.opcode === Opcode.UI_READY, timeoutMs);
    this.writeFrame(this.allocSeq(), Opcode.VIEWER_REGISTER, payload);

    const [ack] = await Promise.all([ackPromise, readyPromise]);
    if (ack.payload.length >= 4) {
      this.sessionToken = new DataView(
        ack.payload.buffer,
        ack.payload.byteOffset,
        ack.payload.byteLength,
      ).getUint32(0, true);
    }

    return { sessionToken: this.sessionToken };
  }

  /** Allows trailing UI tree frames (0x4e92 / 0x4e95) to settle after ready or a tap. */
  async collectFor(durationMs: number): Promise<void> {
    await delay(durationMs);
  }

  /**
   * Sends a paced DOWN -> wait -> UP touch event (0x4ee9).
   * Serialized through an internal queue so back-to-back calls cannot overlap.
   */
  tap(
    parentHandle: number,
    controlHandle: number,
    holdMs = this.opts.tapHoldMs ?? 100,
  ): Promise<void> {
    const minGapMs = this.opts.minTapGapMs ?? 150;
    const run = async (): Promise<void> => {
      if (this.lastTapEndedAt > 0) {
        const elapsed = performance.now() - this.lastTapEndedAt;
        if (elapsed < minGapMs) {
          await delay(minGapMs - elapsed);
        }
      }
      this.writeRaw(encodeTouchEvent(parentHandle, controlHandle, TouchAction.DOWN));
      await delay(holdMs);
      this.writeRaw(encodeTouchEvent(parentHandle, controlHandle, TouchAction.UP));
      this.lastTapEndedAt = performance.now();
    };
    const next = this.tapQueue.then(run, run);
    this.tapQueue = next.catch(() => {});
    return next;
  }

  /**
   * Resolves a clickable button by label and taps it with pacing.
   * Throws if multiple visible buttons share the same label unless `allowAmbiguous` is set.
   */
  async tapLabel(
    label: string,
    opts: { holdMs?: number; allowAmbiguous?: boolean; index?: number } = {},
  ): Promise<boolean> {
    const matches = this.ui.findButtonsByLabel(label, { visibleOnly: true });
    if (matches.length === 0) return false;
    if (opts.index !== undefined) {
      const idx = opts.index - 1;
      const target = matches[idx];
      if (!target) {
        throw new Error(`Label "${label}" index ${opts.index} out of range (1..${matches.length})`);
      }
      await this.tap(target.parentHandle, target.controlHandle, opts.holdMs);
      return true;
    }
    if (matches.length > 1 && !opts.allowAmbiguous) {
      throw new Error(
        `Ambiguous label "${label}" matched ${matches.length} visible buttons`,
      );
    }
    const match = matches[0]!;
    await this.tap(match.parentHandle, match.controlHandle, opts.holdMs);
    return true;
  }

  async close(): Promise<void> {
    const sock = this.socket;
    this.socket = undefined;
    this.decoder.reset();
    this.sessionToken = undefined;
    if (!sock || sock.destroyed) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        sock.destroy();
        resolve();
      }, 250);
      sock.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      sock.end();
    });
  }

  private allocSeq(): number {
    const seq = this.nextSeq & 0xffff;
    this.nextSeq = (this.nextSeq + 1) & 0xffff;
    if (this.nextSeq === 0) this.nextSeq = 1;
    return seq;
  }

  private writeRaw(bytes: Uint8Array): void {
    if (!this.socket || this.socket.destroyed) {
      throw new Error("Client is not connected");
    }
    this.socket.write(bytes);
  }

  private writeFrame(flags: number, opcode: number, payload?: Uint8Array): void {
    this.writeRaw(encodeFrame(flags, opcode, payload));
  }

  private handleData(chunk: Buffer): void {
    let frames: Frame[];
    try {
      frames = this.decoder.push(
        new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
      );
    } catch (err) {
      this.rejectAllWaiters(err instanceof Error ? err : new Error(String(err)));
      this.socket?.destroy();
      return;
    }

    for (const frame of frames) {
      try {
        this.ui.applyFrame(frame);
      } catch (err) {
        this.parseErrorCount++;
        this.opts.onParseError?.(frame, err);
      }
      this.opts.onFrame?.(frame);

      for (let i = this.frameWaiters.length - 1; i >= 0; i--) {
        const w = this.frameWaiters[i]!;
        if (w.predicate(frame)) {
          clearTimeout(w.timer);
          this.frameWaiters.splice(i, 1);
          w.resolve(frame);
        }
      }
    }
  }

  private waitForFrame(
    predicate: (frame: Frame) => boolean,
    timeoutMs: number,
  ): Promise<Frame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.frameWaiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.frameWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms`));
      }, timeoutMs);
      this.frameWaiters.push({ predicate, resolve, reject, timer });
    });
  }

  private rejectAllWaiters(err: Error): void {
    while (this.frameWaiters.length > 0) {
      const w = this.frameWaiters.pop()!;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }
}

/**
 * Broadcasts UDP port 444 discovery packets and collects controller replies.
 */
export async function discoverControllers(
  opts: {
    broadcastAddress?: string;
    port?: number;
    timeoutMs?: number;
    kind?: "viewer" | "extended";
  } = {},
): Promise<DiscoveryResult[]> {
  const broadcastAddress = opts.broadcastAddress ?? "255.255.255.255";
  const port = opts.port ?? DEFAULT_DISCOVERY_PORT;
  const timeoutMs = opts.timeoutMs ?? 1500;
  const kind = opts.kind ?? "viewer";
  const query = encodeDiscoveryQuery(kind);

  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket("udp4");
    const seen = new Map<string, DiscoveryResult>();
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (!closed) {
        closed = true;
        sock.close();
      }
    };

    sock.on("error", (err) => {
      cleanup();
      reject(err);
    });

    sock.on("message", (msg, rinfo) => {
      const parsed = parseDiscoveryReply(
        new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength),
      );
      if (parsed) {
        parsed.sourceIp = rinfo.address;
        seen.set(`${parsed.kind}:${parsed.ip}:${parsed.port}`, parsed);
      }
    });

    sock.bind(0, () => {
      if (closed) return;
      sock.setBroadcast(true);
      sock.send(query, port, broadcastAddress, (err) => {
        if (err) {
          cleanup();
          reject(err);
        }
      });
      timer = setTimeout(() => {
        cleanup();
        resolve([...seen.values()]);
      }, timeoutMs);
    });
  });
}
