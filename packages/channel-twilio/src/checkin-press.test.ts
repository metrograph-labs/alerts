import { describe, expect, it, vi } from "vitest";
import {
  ACK_PRESS_TEXTS,
  ACK_PRESS_TTL_S,
  ackPressKey,
  ackPressUrl,
  CHECK_IN_PRESS_PATH,
  CHECK_IN_PRESS_TEXTS,
  CHECK_IN_PRESS_TIMEOUT_MS,
  CHECK_IN_PRESS_TTL_S,
  checkInPressFunction,
  checkInPressKey,
  checkInPressUrl,
  type CheckInPressItem,
  type CheckInPressPorts,
} from "./checkin-press.ts";

// A fake call SID: no value is real.
const CALL = `CA${"a1".repeat(16)}`;
const PRESS = { checkin: "daily", copy: "slot-b", Digits: "1", CallSid: CALL };
const NOW = Date.UTC(2026, 0, 2, 3, 4, 5);

function portsOf(record: (item: CheckInPressItem) => Promise<void> = async () => undefined) {
  const items: CheckInPressItem[] = [];
  const lines: string[] = [];
  const ports: CheckInPressPorts = {
    record: (item) => {
      items.push(item);
      return record(item);
    },
    now: () => NOW,
    log: (line) => void lines.push(line),
  };
  return { ports, items, lines };
}

const said = (text: string) => `<Say>${text}</Say>`;

describe("checkInPressUrl", () => {
  it("gives the base, the path, the check-in and the copy, with each value escaped", () => {
    expect(checkInPressUrl("https://functions.example.net", "daily", "slot-b")).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?checkin=daily&copy=slot-b`);
    expect(checkInPressUrl("https://functions.example.net", "a&b", "c d")).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?checkin=a%26b&copy=c+d`);
    expect(checkInPressUrl("https://functions.example.net", "daily", "slot-b", true)).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?checkin=daily&copy=slot-b&code=1`);
  });
});

describe("checkInPressKey", () => {
  it("joins the copy, the check-in and the call with a dot", () => {
    expect(checkInPressKey("slot-b", "daily", CALL)).toBe(`slot-b.daily.${CALL}`);
  });
});

describe("checkInPressFunction", () => {
  it("writes one item with the key, the data and a TTL of one hour, and says the text taken (AL-278)", async () => {
    const { ports, items, lines } = portsOf();
    const reply = await checkInPressFunction(ports, PRESS);
    expect(reply.status).toBe(200);
    expect(reply.type).toBe("text/xml");
    expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.taken));
    expect(CHECK_IN_PRESS_TEXTS.taken).toBe("The check-in is recorded. Goodbye.");
    expect(items).toEqual([{ key: `slot-b.daily.${CALL}`, data: { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:04:05.000Z" }, ttl: 3_600 }]);
    expect(CHECK_IN_PRESS_TTL_S).toBe(3_600);
    expect(CHECK_IN_PRESS_TIMEOUT_MS).toBeLessThan(10_000);
    expect(lines).toHaveLength(1);
    // The log line names no call SID.
    expect(JSON.stringify(lines)).not.toContain(CALL);
  });

  it("says the text key for each key other than 1, and writes nothing", async () => {
    for (const digits of ["2", "0", "#", "", undefined]) {
      const { ports, items } = portsOf();
      const reply = await checkInPressFunction(ports, { ...PRESS, Digits: digits });
      expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.key));
      expect(items).toEqual([]);
    }
  });

  it("writes the digits of a code, says that the code is received, and logs no digit", async () => {
    const { ports, items, lines } = portsOf();
    const reply = await checkInPressFunction(ports, { ...PRESS, code: "1", Digits: "4711" });
    expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.code));
    expect(items).toEqual([{ key: `slot-b.daily.${CALL}`, data: { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:04:05.000Z", code: "4711" }, ttl: 3_600 }]);
    expect(reply.body + JSON.stringify(lines)).not.toContain("4711");
    // The Function does not know the code, thus one digit is a code too. The copy refuses it.
    for (const digits of ["", "12345678901", "12a4", undefined]) {
      const other = portsOf();
      expect((await checkInPressFunction(other.ports, { ...PRESS, code: "1", Digits: digits })).body).toContain(said(CHECK_IN_PRESS_TEXTS.key));
      expect(other.items).toEqual([]);
    }
    // An address with no code takes only the key 1.
    expect((await checkInPressFunction(portsOf().ports, { ...PRESS, Digits: "4711" })).body).toContain(said(CHECK_IN_PRESS_TEXTS.key));
  });

  it("says the text refused for a bad id or a bad call SID, and writes nothing", async () => {
    const bad = [
      { ...PRESS, checkin: "" },
      { ...PRESS, checkin: "a b" },
      { ...PRESS, copy: undefined },
      { ...PRESS, copy: "x".repeat(65) },
      { ...PRESS, CallSid: undefined },
      { ...PRESS, CallSid: "CA123" },
      { ...PRESS, CallSid: `CB${"0".repeat(32)}` },
      { ...PRESS, CallSid: `CA${"g".repeat(32)}` },
    ];
    for (const params of bad) {
      const { ports, items, lines } = portsOf();
      expect((await checkInPressFunction(ports, params)).body).toContain(said(CHECK_IN_PRESS_TEXTS.refused));
      expect(items).toEqual([]);
      expect(lines).toHaveLength(1);
    }
  });

  it("says the text refused when the write fails, and logs the reason", async () => {
    const { ports, items, lines } = portsOf(() => Promise.reject(new Error("The resource was not found.")));
    const reply = await checkInPressFunction(ports, PRESS);
    expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.refused));
    expect(items).toHaveLength(1);
    expect(lines.join(" ")).toContain("The resource was not found.");
  });

  it("says the text refused when the write takes longer than the time limit", async () => {
    vi.useFakeTimers();
    try {
      const { ports } = portsOf(() => new Promise<void>(() => undefined));
      const replied = checkInPressFunction(ports, PRESS);
      await vi.advanceTimersByTimeAsync(CHECK_IN_PRESS_TIMEOUT_MS);
      expect((await replied).body).toContain(said(CHECK_IN_PRESS_TEXTS.refused));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the press of an alert call", () => {
  const ACK = { ack: "1", Digits: "1", CallSid: CALL };

  it("writes one item with the SID of the call and a TTL of one day, and says that the alert is acknowledged", async () => {
    const { ports, items, lines } = portsOf();
    expect((await checkInPressFunction(ports, ACK)).body).toContain(said(ACK_PRESS_TEXTS.taken));
    expect(items).toEqual([{ key: ackPressKey(CALL), data: { ack: true, at: "2026-01-02T03:04:05.000Z" }, ttl: 86_400 }]);
    expect(ACK_PRESS_TTL_S).toBe(86_400);
    expect(ackPressUrl("https://functions.example.net")).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?ack=1`);
    expect(JSON.stringify(lines)).not.toContain(CALL);
  });

  it("writes nothing for each other key and for a bad SID of the call", async () => {
    for (const digits of ["2", "11", "", undefined]) {
      const { ports, items } = portsOf();
      expect((await checkInPressFunction(ports, { ...ACK, Digits: digits })).body).toContain(said(ACK_PRESS_TEXTS.key));
      expect(items).toEqual([]);
    }
    for (const sid of [undefined, "CA123", `CB${"0".repeat(32)}`]) {
      const { ports, items, lines } = portsOf();
      expect((await checkInPressFunction(ports, { ...ACK, CallSid: sid })).body).toContain(said(ACK_PRESS_TEXTS.refused));
      expect(items).toEqual([]);
      expect(lines).toHaveLength(1);
    }
  });

  it("says that the acknowledgment did not go when the write fails", async () => {
    const { ports, lines } = portsOf(() => Promise.reject(new Error("The resource was not found.")));
    expect((await checkInPressFunction(ports, ACK)).body).toContain(said(ACK_PRESS_TEXTS.refused));
    expect(lines.join(" ")).toContain("The resource was not found.");
  });
});
