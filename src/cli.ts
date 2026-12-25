#!/usr/bin/env node
import { parseArgs } from "node:util";
import { discoverControllers, ViewerClient } from "./client.ts";
import {
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_VIEWER_PORT,
  formatHexHandle,
  opcodeName,
} from "./protocol.ts";

function usage(): void {
  console.log(`Usage:
  elan-viewer discover [--extended] [--broadcast <ip>] [--port 444] [--timeout <ms>] [--json]
  elan-viewer ping     --host <ip> [--port 2198] [--json]
  elan-viewer inspect  --host <ip> [--port 2198] [--wait <ms>] [--json]
  elan-viewer labels   --host <ip> [--port 2198] [--wait <ms>] [--all] [--json]
  elan-viewer tree     --host <ip> [--port 2198] [--wait <ms>]
  elan-viewer press    --host <ip> (--label <text> [--index <n>] | --parent <hex> --control <hex> [--force]) [--hold-ms <ms>] [--dry-run] [--port 2198] [--wait <ms>] [--json]

Environment:
  VIEWER_HOST   Default controller host if --host is omitted
  VIEWER_PORT   Default port (2198)`);
}

function parsePositiveInt(
  raw: string | undefined,
  name: string,
  fallback: number,
  max?: number,
): number {
  if (raw === undefined) return fallback;
  if (raw.trim() === "") throw new Error(`Invalid --${name} value: "${raw}"`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || (max !== undefined && n > max)) {
    throw new Error(`Invalid --${name} value: "${raw}"`);
  }
  return n;
}

function parseHandle(raw: string | undefined, name: string): number {
  if (!raw || raw.trim() === "") throw new Error(`Missing --${name}`);
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) {
    throw new Error(`Invalid --${name} handle: "${raw}"`);
  }
  return n >>> 0;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      extended: { type: "boolean" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
      broadcast: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      timeout: { type: "string" },
      wait: { type: "string" },
      "hold-ms": { type: "string" },
      index: { type: "string" },
      label: { type: "string" },
      parent: { type: "string" },
      control: { type: "string" },
    },
  });

  const cmd = positionals[0];
  if (values.help || !cmd) {
    usage();
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  if (cmd === "discover") {
    const kind = values.extended ? "extended" : "viewer";
    const timeoutMs = parsePositiveInt(values.timeout, "timeout", 1500);
    const port = parsePositiveInt(values.port, "port", DEFAULT_DISCOVERY_PORT, 65535);
    const found = await discoverControllers({
      kind,
      timeoutMs,
      port,
      broadcastAddress: values.broadcast,
    });
    if (values.json) {
      console.log(JSON.stringify(found, null, 2));
      if (found.length === 0) process.exitCode = 1;
      return;
    }
    if (found.length === 0) {
      console.log("No controllers found.");
      process.exitCode = 1;
      return;
    }
    for (const c of found) {
      const mac = c.mac ? ` mac=${c.mac}` : "";
      const src = c.sourceIp && c.sourceIp !== c.ip ? ` from=${c.sourceIp}` : "";
      console.log(`${c.ip}:${c.port}  kind=${c.kind}  name="${c.name}"${mac}${src}`);
    }
    return;
  }

  if (!["ping", "inspect", "labels", "tree", "press"].includes(cmd)) {
    console.error(`Unknown command: ${cmd}`);
    usage();
    process.exitCode = 2;
    return;
  }

  const host = values.host ?? process.env.VIEWER_HOST;
  if (!host) {
    console.error("Missing --host <ip> (or VIEWER_HOST env var).");
    process.exitCode = 2;
    return;
  }
  const port = parsePositiveInt(
    values.port ?? process.env.VIEWER_PORT,
    "port",
    DEFAULT_VIEWER_PORT,
    65535,
  );
  const waitMs = parsePositiveInt(values.wait, "wait", 1200);
  const holdMs = parsePositiveInt(values["hold-ms"], "hold-ms", 100);

  if (cmd === "press") {
    const hasLabel = values.label !== undefined;
    const hasHandles = values.parent !== undefined || values.control !== undefined;
    if (hasLabel === hasHandles) {
      console.error("press requires exactly one of --label <text> or --parent <hex> --control <hex>.");
      process.exitCode = 2;
      return;
    }
    if (hasHandles) {
      parseHandle(values.parent, "parent");
      parseHandle(values.control, "control");
    }
  }

  const counts = new Map<string, number>();
  let totalBytes = 0;
  let totalFrames = 0;

  const client = new ViewerClient({
    host,
    port,
    tapHoldMs: holdMs,
    onFrame: (f) => {
      totalFrames++;
      totalBytes += 8 + f.payload.length;
      const key = opcodeName(f.opcode);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
  });

  try {
    await client.connect();

    if (cmd === "ping") {
      const rtt = await client.ping();
      if (values.json) {
        console.log(JSON.stringify({ host, port, rttMs: Number(rtt.toFixed(2)) }, null, 2));
      } else {
        console.log(`PONG from ${host}:${port} in ${rtt.toFixed(1)} ms`);
      }
      return;
    }

    const reg = await client.registerViewer();
    await client.collectFor(waitMs);

    if (cmd === "inspect") {
      const labels = client.ui.getLabels({ visibleOnly: !values.all });
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              host,
              port,
              sessionToken: reg.sessionToken !== undefined ? formatHexHandle(reg.sessionToken) : null,
              frames: totalFrames,
              bytes: totalBytes,
              nodesParsed: client.ui.nodes.size,
              parseErrors: client.parseErrorCount,
              viewport: client.ui.rootWindowSize ?? null,
              opcodes: Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1])),
              labels: labels.map((l) => ({
                handle: formatHexHandle(l.handle),
                parentHandle: formatHexHandle(l.parentHandle),
                visible: l.visible,
                text: l.text,
              })),
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(`Connected: ${host}:${port}`);
      console.log(
        `Session token: ${reg.sessionToken !== undefined ? formatHexHandle(reg.sessionToken) : "none"}`,
      );
      console.log(`Frames: ${totalFrames} (${totalBytes} bytes)`);
      console.log(`UI nodes parsed: ${client.ui.nodes.size} (parse errors: ${client.parseErrorCount})`);
      if (client.ui.rootWindowSize) {
        const { landscape: l, portrait: p } = client.ui.rootWindowSize;
        console.log(`Viewport: landscape=${l.w}x${l.h} portrait=${p.w}x${p.h}`);
      }
      console.log("\nOpcode summary:");
      for (const [k, v] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${k.padEnd(24)} ${v}`);
      }
      console.log(`\n${values.all ? "All labels" : "Visible labels"}:`);
      for (const lbl of labels) {
        console.log(
          `  ${formatHexHandle(lbl.handle)} (parent ${formatHexHandle(lbl.parentHandle)}): "${lbl.text}"`,
        );
      }
      return;
    }

    if (cmd === "labels") {
      const labels = client.ui.getLabels({ visibleOnly: !values.all });
      if (values.json) {
        console.log(
          JSON.stringify(
            labels.map((l) => ({
              handle: formatHexHandle(l.handle),
              parentHandle: formatHexHandle(l.parentHandle),
              visible: l.visible,
              text: l.text,
            })),
            null,
            2,
          ),
        );
        return;
      }
      for (const lbl of labels) {
        console.log(`${formatHexHandle(lbl.handle)}  "${lbl.text}"`);
      }
      return;
    }

    if (cmd === "tree") {
      console.log(client.ui.formatTree());
      return;
    }

    if (cmd === "press") {
      let parentHandle: number;
      let controlHandle: number;
      let targetLabel = values.label ?? "";

      if (values.parent !== undefined && values.control !== undefined) {
        parentHandle = parseHandle(values.parent, "parent");
        controlHandle = parseHandle(values.control, "control");
        if (!values.force && !client.ui.nodes.has(controlHandle)) {
          console.error(
            `Handle ${formatHexHandle(controlHandle)} not present in live UI tree (handles are session-scoped; pass --force to override).`,
          );
          process.exitCode = 1;
          return;
        }
      } else {
        const matches = client.ui.findButtonsByLabel(targetLabel, { visibleOnly: true });
        if (matches.length === 0) {
          console.error(`No visible clickable button found with label "${targetLabel}".`);
          process.exitCode = 1;
          return;
        }
        if (values.index !== undefined) {
          const idx = parsePositiveInt(values.index, "index", 1, matches.length);
          parentHandle = matches[idx - 1]!.parentHandle;
          controlHandle = matches[idx - 1]!.controlHandle;
        } else if (matches.length > 1) {
          console.error(
            `Ambiguous label "${targetLabel}" matched ${matches.length} visible buttons. Re-run with --index <1..${matches.length}>:`,
          );
          matches.forEach((m, i) => {
            const r = m.node.landscapeRect;
            console.error(
              `  --index ${i + 1}: rect=(${r.x},${r.y},${r.w},${r.h})`,
            );
          });
          process.exitCode = 1;
          return;
        } else {
          parentHandle = matches[0]!.parentHandle;
          controlHandle = matches[0]!.controlHandle;
        }
      }

      if (values["dry-run"]) {
        const out = {
          dryRun: true,
          parentHandle: formatHexHandle(parentHandle),
          controlHandle: formatHexHandle(controlHandle),
          holdMs,
        };
        console.log(values.json ? JSON.stringify(out, null, 2) : `DRY RUN: would tap parent=${out.parentHandle} control=${out.controlHandle} hold=${holdMs}ms`);
        return;
      }

      await client.tap(parentHandle, controlHandle, holdMs);
      await client.collectFor(waitMs);

      const labels = client.ui.getLabels({ visibleOnly: !values.all });
      if (values.json) {
        console.log(
          JSON.stringify(
            {
              tapped: {
                parentHandle: formatHexHandle(parentHandle),
                controlHandle: formatHexHandle(controlHandle),
                holdMs,
              },
              labels: labels.map((l) => ({
                handle: formatHexHandle(l.handle),
                visible: l.visible,
                text: l.text,
              })),
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(
        `Tapped parent=${formatHexHandle(parentHandle)} control=${formatHexHandle(controlHandle)}. Current labels:`,
      );
      for (const lbl of labels) {
        console.log(`  ${formatHexHandle(lbl.handle)}  "${lbl.text}"`);
      }
      return;
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
