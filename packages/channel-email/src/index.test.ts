import { addressProblems, channelDescriptorSchema, optInFields, type Level, type Message, type PersonId, type ReportId } from "@mark1russell7/alerts";
import type { EmailRaw, EmailTransport, EmailTransportReply } from "@procedures/notify/email";
import { describe, expect, it } from "vitest";
import { createEmailChannel, EMAIL_CHANNEL, EMAIL_PROVIDER, emailDescriptor, emailFailureOf, emailTextOf } from "./index.ts";

const AT = Date.UTC(2026, 11, 1, 19, 0);
// Made-up addresses of the reserved domain example.com (RFC 2606). No real person has them.
const TO = "alert.reader@example.com";
const FROM = { address: "alerts.sender@example.com", name: "Alerts" };
const KEY = "a1".repeat(32);

const message = (level: Level, extra: Partial<Message> = {}): Message => ({
  key: KEY,
  person: "person-1" as PersonId,
  level,
  title: "Tornado warning",
  body: "Take shelter now.",
  incident: "report-1" as ReportId,
  quiet: false,
  ...extra,
});

/** A fake transport: it keeps each raw message and gives the reply, or throws the error. */
function fakeTransport(answer: EmailTransportReply | { readonly error: unknown } = { accepted: [TO], rejected: [] }): { readonly transport: EmailTransport; readonly sent: EmailRaw[] } {
  const sent: EmailRaw[] = [];
  const transport: EmailTransport = (raw) => {
    sent.push(raw);
    return "error" in answer ? Promise.reject(answer.error) : Promise.resolve(answer);
  };
  return { transport, sent };
}

// The body of a raw message is base64 after the empty line.
const bodyOf = (raw: EmailRaw): string => Buffer.from(raw.text.split("\r\n\r\n")[1]!.replace(/\r\n/gu, ""), "base64").toString("utf8");

const channel = (transport: EmailTransport, optIn: (address: string) => boolean = () => true) => createEmailChannel({ transport, from: FROM, optIn, now: () => AT });

describe("the descriptor of the email channel", () => {
  it("passes the schema of the core, and its address needs the opt-in", () => {
    const descriptor = emailDescriptor();
    expect(channelDescriptorSchema.safeParse(descriptor).success).toBe(true);
    expect(descriptor.id).toBe(EMAIL_CHANNEL);
    expect(descriptor.dependsOn).toEqual([EMAIL_PROVIDER]);
    expect(emailDescriptor("provider:mail-test").dependsOn).toEqual(["provider:mail-test"]);
    expect(optInFields(descriptor).map((field) => field.name)).toEqual(["address"]);
  });

  it("accepts an email address and refuses other values", () => {
    const descriptor = emailDescriptor();
    for (const address of [TO, "a@b.co", "first.last+alerts@mail.example.org"]) expect(addressProblems({ address }, descriptor), address).toEqual([]);
    for (const address of ["", "no-at.example.com", "two@@example.com", "space in@example.com", "no-dot@example", "<a@example.com>"]) expect(addressProblems({ address }, descriptor), address).toHaveLength(1);
  });
});

describe("the send of the email channel", () => {
  it("sends one email with the key as its Message-ID, and gives its id as the receipt", async () => {
    const { transport, sent } = fakeTransport();
    const outcome = await channel(transport).send({ message: message("urgent", { url: "https://example.test/alert", why: "your home" }), address: { address: TO } });
    expect(outcome).toEqual({ ok: true, receipt: { id: `<${KEY}@example.com>` }, accepted: AT });
    expect(sent).toHaveLength(1);
    const raw = sent[0]!;
    expect(raw.envelope).toEqual({ from: FROM.address, to: [TO] });
    expect(raw.id).toBe(`<${KEY}@example.com>`);
    expect(raw.text).toContain("Subject: Tornado warning\r\n");
    expect(raw.text).toContain("Auto-Submitted: auto-generated\r\n");
    // The builder of notify ends each line with CR LF, as RFC 5322 asks.
    expect(bodyOf(raw)).toBe("Take shelter now.\r\n\r\nhttps://example.test/alert\r\n\r\nWhy: your home");
  });

  it("sends the same Message-ID for the same key, thus a client shows one email of two copies", async () => {
    const { transport, sent } = fakeTransport();
    await channel(transport).send({ message: message("urgent"), address: { address: TO } });
    await channel(transport).send({ message: message("urgent"), address: { address: TO } });
    expect(sent.map((raw) => raw.id)).toEqual([sent[0]!.id, sent[0]!.id]);
  });

  it("sends nothing to an address with no opt-in, and nothing after the message expires", async () => {
    const { transport, sent } = fakeTransport();
    expect(await channel(transport, () => false).send({ message: message("urgent"), address: { address: TO } })).toMatchObject({ ok: false, kind: "consent" });
    expect(await channel(transport).send({ message: message("urgent"), address: {} })).toMatchObject({ ok: false, kind: "consent" });
    expect(await channel(transport).send({ message: message("urgent", { expires: AT }), address: { address: TO } })).toMatchObject({ ok: false, kind: "expired" });
    expect(sent).toEqual([]);
  });

  it("gives the opt-in check the address and the time of the send", async () => {
    const asked: [string, number][] = [];
    const { transport } = fakeTransport();
    await createEmailChannel({ transport, from: FROM, now: () => AT, optIn: (address, at) => (asked.push([address, at]), true) }).send({ message: message("notice"), address: { address: TO } });
    expect(asked).toEqual([[TO, AT]]);
  });

  it("maps each failure of the transport to a kind of the core", async () => {
    const cases: [unknown, string][] = [
      [Object.assign(new Error("bad keys"), { code: "EAUTH" }), "auth"],
      [Object.assign(new Error("try later"), { responseCode: 451 }), "rate-limited"],
      [Object.assign(new Error("no such user"), { responseCode: 550 }), "refused"],
      [Object.assign(new Error("slow"), { code: "ETIMEDOUT" }), "timeout"],
      [new Error("socket closed"), "network"],
    ];
    for (const [error, kind] of cases) {
      const { transport } = fakeTransport({ error });
      expect(await channel(transport).send({ message: message("urgent"), address: { address: TO } }), kind).toMatchObject({ ok: false, kind });
    }
    const none = fakeTransport({ accepted: [], rejected: [TO] });
    expect(await channel(none.transport).send({ message: message("urgent"), address: { address: TO } })).toMatchObject({ ok: false, kind: "refused" });
  });

  it("refuses a message that the builder refuses, and names no address", () => {
    const outcome = emailFailureOf({ ok: false, kind: "invalid", error: `the address "${TO}" is not valid` });
    expect(outcome).toMatchObject({ ok: false, kind: "refused" });
    expect(outcome.message).not.toContain("example.com");
  });
});

describe("the text, the status and the cancel of the email channel", () => {
  it("puts the link and the why line after the body, and drops an absent field", () => {
    expect(emailTextOf({ body: "Body." })).toBe("Body.");
    expect(emailTextOf({ body: "Body.", why: "your work" })).toBe("Body.\n\nWhy: your work");
  });

  it("gives accepted as the status, and the cancel does nothing", async () => {
    const { transport } = fakeTransport();
    const procedures = channel(transport);
    expect(await procedures.status({ receipt: { id: "x" } })).toMatchObject({ state: "accepted", at: AT });
    await expect(procedures.cancel({ receipt: { id: "x" } })).resolves.toBeUndefined();
  });
});
