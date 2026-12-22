/**
 * The fault test of the email channel on its real SMTP client. The mail server is a small script on the loopback host. A
 * proxy of `@mark1russell7/rigor-proxy` puts the faults of a plan between the client and the server. Each fault gives
 * one failure of the core, and the channel does not throw.
 */
import { createServer, type AddressInfo, type Server } from "node:net";
import type { Message, PersonId, ReportId, SendOutcome } from "@mark1russell7/alerts";
import { faultPlanOf, type Fault } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { afterEach, describe, expect, it } from "vitest";
import { createEmailChannel, smtpTransport } from "./index.ts";

// Made-up addresses of the reserved domain example.com (RFC 2606). No real person has them.
const TO = "alert.reader@example.com";
const FROM = "alerts.sender@example.com";
const PASSWORD = "app-password-value";
const MESSAGE: Message = { key: "b2".repeat(32), person: "person-1" as PersonId, level: "urgent", title: "Flood warning", body: "Move to high ground.", incident: "report-1" as ReportId, quiet: false };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const closed = (server: Server): Promise<void> => new Promise((resolve) => server.close(() => resolve()));

/** A mail server that gives its greeting and refuses each command after it. It keeps each line that it gets. */
async function mailServer(greeting: string): Promise<{ readonly port: number; readonly lines: string[] }> {
  const lines: string[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (bytes: Buffer) => {
      lines.push(bytes.toString("utf8"));
      socket.write("502 no command\r\n");
    });
    socket.write(`${greeting}\r\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => closed(server));
  return { port: (server.address() as AddressInfo).port, lines };
}

/** This function sends one email through the port with the SMTP client of the channel. */
function sendTo(port: number, timeoutMs: number): Promise<SendOutcome> {
  const transport = smtpTransport({ host: "127.0.0.1", port, secure: false, user: FROM, password: PASSWORD });
  return createEmailChannel({ transport, from: { address: FROM }, optIn: () => true, timeoutMs }).send({ message: MESSAGE, address: { address: TO } });
}

/** This function sends one email through a proxy that applies one fault to the greeting of the server. */
async function sendWith(fault: Pick<Fault, "direction" | "at"> & ({ readonly kind: "reset" } | { readonly kind: "cut" } | { readonly kind: "stall"; readonly ms: number }), timeoutMs: number) {
  const server = await mailServer("220 mail.example.test ready");
  const proxy = await startFaultProxy({ target: { port: server.port }, plan: faultPlanOf([{ connection: 0, ...fault }]), protocol: "tcp" });
  closers.push(() => proxy.close());
  const outcome = await sendTo(proxy.port, timeoutMs);
  return { outcome, kinds: proxy.records.map((record) => record.kind) };
}

describe("the faults of the mail server", () => {
  it("gives network for a server that resets or closes the connection", async () => {
    for (const kind of ["reset", "cut"] as const) {
      const { outcome, kinds } = await sendWith({ kind, direction: "down", at: { frame: 0 } }, 5_000);
      expect(kinds, kind).toEqual([kind]);
      expect(outcome, kind).toMatchObject({ ok: false, kind: "network" });
    }
  });

  it("gives timeout for a server that stalls, and does not wait for the end of the stall", async () => {
    const started = performance.now();
    const { outcome, kinds } = await sendWith({ kind: "stall", ms: 60_000, direction: "down", at: { ms: 0 } }, 300);
    expect(kinds).toEqual(["stall"]);
    expect(outcome).toMatchObject({ ok: false, kind: "timeout" });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("gives network for a port with no server", async () => {
    const server = await mailServer("220 mail.example.test ready");
    await closers.pop()?.();
    expect(await sendTo(server.port, 5_000)).toMatchObject({ ok: false, kind: "network" });
  });

  it("gives rate-limited for a server that is busy", async () => {
    const server = await mailServer("421 mail.example.test is busy");
    expect(await sendTo(server.port, 5_000)).toMatchObject({ ok: false, kind: "rate-limited" });
  });

  it("does not send the password or the email to a server with no TLS", async () => {
    const server = await mailServer("220 mail.example.test ready");
    const outcome = await sendTo(server.port, 5_000);
    expect(outcome.ok).toBe(false);
    expect(server.lines.length).toBeGreaterThan(0);
    const got = server.lines.join("");
    for (const part of ["AUTH", PASSWORD, Buffer.from(PASSWORD).toString("base64"), TO, "Flood"]) expect(got).not.toContain(part);
  });
});
