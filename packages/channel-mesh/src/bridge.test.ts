// The tests of the Meshtastic bridge (bridges/meshtastic, AL-41-bridge) against the simulated bed node.
//
// The bridge operates as a separate program. The tests start it with Python and a fake of the Meshtastic library, whose
// TCP interface connects to a fake radio in this file. The fake radio carries each text to and from the simulated node.
// Without Python the tests do not operate, except in CI: there a missing Python is a failure.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { wallClock } from "@mark1russell7/algebra/clock";
import { afterEach, describe, expect, it } from "vitest";
import { commandLink, type LineReader, type LinkRunner } from "./link.ts";
import { decodeFrame, encodeFrame } from "./protocol.ts";
import { simulatedNode, type SimulatedNode } from "./testing.ts";

const BRIDGE_DIR = fileURLToPath(new URL("../../../bridges/meshtastic/", import.meta.url));
const SCRIPT = join(BRIDGE_DIR, "alerts_mesh_bridge.py");
const FAKES = join(BRIDGE_DIR, "test", "fake");
const PYTHON = process.platform === "win32" ? "python" : "python3";
const HAS_PYTHON = spawnSync(PYTHON, ["--version"], { encoding: "utf8" }).status === 0;
const POSIX = process.platform !== "win32";
const CHANNEL = 1;

const env = { ...process.env, PYTHONPATH: FAKES, PYTHONDONTWRITEBYTECODE: "1", PYTHONUNBUFFERED: "1" };

/** The exit code of each program that the reader started, in order. */
const listenExits: (number | null)[] = [];

const run: LinkRunner = (argv, signal, limit) =>
  new Promise((resolve) => {
    const child = spawn(argv[0] ?? "", argv.slice(1), { env, stdio: ["ignore", "ignore", "ignore"], signal });
    const timer = setTimeout(() => child.kill(), limit);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ exitCode: -1, notStarted: true });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? -1 });
    });
  });

const read: LineReader = async function* (argv, signal) {
  const child = spawn(argv[0] ?? "", argv.slice(1), { env, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
  const stop = (): void => {
    child.kill("SIGTERM");
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for await (const line of createInterface({ input: child.stdout })) yield line;
  } finally {
    signal.removeEventListener("abort", stop);
    listenExits.push(await exited);
  }
};

/** A fake radio: the TCP server of the fake library. A text from the bridge goes up, and a packet goes down to the bridge. */
interface FakeRadio {
  readonly port: number;
  readonly ups: { text: string; channel: number; noNodes: boolean }[];
  connections(): number;
  down(packet: unknown): void;
  /** This method ends each connection, as a node that the cable lost. */
  drop(): void;
  close(): Promise<void>;
}

const fakeRadio = async (up: (text: string, channel: number) => void): Promise<FakeRadio> => {
  const sockets = new Set<Socket>();
  const ups: FakeRadio["ups"] = [];
  let opened = 0;
  const server: Server = createServer((socket) => {
    opened += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end = buffer.indexOf("\n");
      while (end >= 0) {
        const item = JSON.parse(buffer.slice(0, end)) as { text: string; channel: number; noNodes: boolean };
        buffer = buffer.slice(end + 1);
        ups.push(item);
        up(item.text, item.channel);
        end = buffer.indexOf("\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    ups,
    connections: () => opened,
    down(packet) {
      for (const socket of sockets) socket.write(`${JSON.stringify(packet)}\n`);
    },
    drop() {
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
};

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
};

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("The wait passed its time limit.");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const textPacket = (text: string, channel: number): unknown => ({ from: 7, fromId: "!00000007", channel, decoded: { portnum: "TEXT_MESSAGE_APP", text } });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe.skipIf(!HAS_PYTHON && process.env["CI"] === undefined)("the Meshtastic bridge against the simulated node", () => {
  it("has Python in CI", () => {
    expect(HAS_PYTHON).toBe(true);
  });

  const setup = async (control: string) => {
    let node: SimulatedNode | undefined;
    const radio = await fakeRadio((text, channel) => {
      if (channel === CHANNEL) node?.hear(text);
    });
    node = simulatedNode({
      name: "bed-node",
      clock: wallClock(),
      beatMs: 3_600_000,
      firstBeatMs: 3_600_000,
      send: (text) => radio.down(textPacket(text, CHANNEL)),
    });
    const bed = node;
    const link = commandLink({
      send: [PYTHON, SCRIPT, "send", "--control", control],
      listen: [PYTHON, SCRIPT, "listen", "--host", `127.0.0.1:${String(radio.port)}`, "--channel", String(CHANNEL), "--control", control],
      run,
      read,
    });
    const stop = new AbortController();
    const lines: string[] = [];
    const reading = (async () => {
      for await (const line of link.receive(stop.signal)) lines.push(line);
    })();
    cleanups.push(async () => {
      stop.abort();
      await reading;
      node?.close();
      await radio.close();
    });
    await waitFor(() => radio.connections() === 1);
    // The control endpoint opens after the radio connection. A send before it fails, and the channel sends again.
    const probe = encodeFrame({ v: 1, kind: "stop", id: "probe" });
    await waitFor(async () => (await link.send(probe, new AbortController().signal)).ok);
    return { radio, node: bed, link, lines, stop, reading };
  };

  it("sounds the siren of the bed node for an alarm frame, and gives the ack of a push of the button", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mesh-bridge-"));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    const control = POSIX ? join(folder, "c.sock") : `127.0.0.1:${String(await freePort())}`;
    const { radio, node, link, lines } = await setup(control);
    const alarm = encodeFrame({ v: 1, kind: "alarm", id: "a1", level: "urgent", seq: 0 });

    expect(await link.send(alarm, new AbortController().signal)).toEqual({ ok: true });
    await waitFor(() => node.siren());
    expect(node.sounding()).toEqual(["a1"]);
    expect(radio.ups.at(-1)).toEqual({ text: alarm, channel: CHANNEL, noNodes: true });

    // A text of another channel, and a text with a line end, do not come to the channel. The order of the stream holds.
    radio.down(textPacket("other channel", 0));
    radio.down(textPacket("two\nlines", CHANNEL));
    node.press();
    await waitFor(() => lines.length > 0);
    expect(lines).toHaveLength(1);
    const ack = decodeFrame(lines[0] ?? "");
    expect(ack.tag === "ok" && ack.value.kind === "ack" && ack.value.id === "a1").toBe(true);
    expect(node.siren()).toBe(false);
  }, 60_000);

  // On Windows a stop ends the program at once, with no exit code.
  it.skipIf(!POSIX)("ends the program listen with the code 0 at the stop of the runtime", async () => {
    const control = `127.0.0.1:${String(await freePort())}`;
    const { stop, reading } = await setup(control);
    const before = listenExits.length;
    stop.abort();
    await reading;
    expect(listenExits.slice(before)).toEqual([0]);
  }, 60_000);

  it("ends the program listen with the code 1 when the connection to the node is lost", async () => {
    const control = `127.0.0.1:${String(await freePort())}`;
    const { radio, reading } = await setup(control);
    const before = listenExits.length;
    radio.drop();
    await reading;
    expect(listenExits.slice(before)).toEqual([1]);
  }, 60_000);

  it.skipIf(!POSIX)("keeps the socket file for the owner only, and removes it at the end", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mesh-bridge-"));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    const control = join(folder, "c.sock");
    const { stop, reading } = await setup(control);
    expect(statSync(control).mode & 0o777).toBe(0o600);
    stop.abort();
    await reading;
    expect(existsSync(control)).toBe(false);
  }, 60_000);

  it("fails a send when no program listen answers", async () => {
    const control = `127.0.0.1:${String(await freePort())}`;
    const link = commandLink({ send: [PYTHON, SCRIPT, "send", "--control", control], listen: [PYTHON, SCRIPT, "listen"], run, read });
    const frame = encodeFrame({ v: 1, kind: "stop", id: "a1" });
    expect(await link.send(frame, new AbortController().signal)).toEqual({ ok: false, message: "The program send of the mesh link exited with the code 1." });
  }, 30_000);

  it("refuses a bad argument with the code 2", async () => {
    const signal = new AbortController().signal;
    const exit = async (...args: string[]) => (await run([PYTHON, SCRIPT, ...args], signal, 20_000)).exitCode;
    expect(await exit("send", "--control", "127.0.0.1:1", "two\nlines")).toBe(2);
    expect(await exit("send", "--control", "127.0.0.1:1", "x".repeat(234))).toBe(2);
    expect(await exit("send", "--control", "10.0.0.1:4404", "text")).toBe(2);
    expect(await exit("listen", "--control", "127.0.0.1:1", "--channel", "8")).toBe(2);
    expect(await exit("listen", "--port", "a", "--host", "b", "--control", "127.0.0.1:1")).toBe(2);
    expect(await exit("talk")).toBe(2);
  }, 60_000);

  it("ends the program listen with the code 1 when the connection to the node does not open", async () => {
    const signal = new AbortController().signal;
    const control = `127.0.0.1:${String(await freePort())}`;
    expect((await run([PYTHON, SCRIPT, "listen", "--port", "missing", "--control", control], signal, 20_000)).exitCode).toBe(1);
    expect((await run([PYTHON, SCRIPT, "listen", "--host", `127.0.0.1:${String(await freePort())}`, "--control", control], signal, 20_000)).exitCode).toBe(1);
  }, 60_000);
});
