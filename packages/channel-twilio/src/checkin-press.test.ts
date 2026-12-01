import { describe, expect, it } from "vitest";
import { CHECK_IN_PRESS_PATH, CHECK_IN_PRESS_TEXTS, CHECK_IN_PRESS_TIMEOUT_MS, checkInPressFunction, checkInPressUrl, type CheckInPressAnswer, type CheckInPressPorts } from "./checkin-press.ts";

// A fake intake and a fake token: no value is real.
const TARGET = { url: "https://intake.example.net/tell/alerts/checkin", token: "k".repeat(40) };
const PRESS = { checkin: "daily", copy: "slot-b", Digits: "1" };

interface Posted {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}

function portsOf(answer: () => Promise<CheckInPressAnswer>, target: CheckInPressPorts["target"] = (copy) => (copy === "slot-b" ? TARGET : undefined)) {
  const posted: Posted[] = [];
  const lines: string[] = [];
  const ports: CheckInPressPorts = {
    target,
    post: (url, init) => {
      posted.push({ url, headers: init.headers, body: init.body, signal: init.signal });
      return answer();
    },
    log: (line) => void lines.push(line),
  };
  return { ports, posted, lines };
}

const answered = (status: number, body: unknown) => () => Promise.resolve({ ok: status >= 200 && status < 300, json: () => Promise.resolve(body) });
const said = (text: string) => `<Say>${text}</Say>`;

describe("checkInPressUrl", () => {
  it("gives the base, the path, the check-in and the copy, with each value escaped", () => {
    expect(checkInPressUrl("https://functions.example.net", "daily", "slot-b")).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?checkin=daily&copy=slot-b`);
    expect(checkInPressUrl("https://functions.example.net", "a&b", "c d")).toBe(`https://functions.example.net${CHECK_IN_PRESS_PATH}?checkin=a%26b&copy=c+d`);
  });
});

describe("checkInPressFunction", () => {
  it("posts the check-in with the token of the copy, and says the text taken when the intake takes it", async () => {
    const { ports, posted, lines } = portsOf(answered(200, { ok: true }));
    const reply = await checkInPressFunction(ports, PRESS);
    expect(reply.status).toBe(200);
    expect(reply.type).toBe("text/xml");
    expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.taken));
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ url: TARGET.url, headers: { "content-type": "application/json", authorization: `Bearer ${TARGET.token}` }, body: JSON.stringify({ checkIn: "daily" }) });
    expect(posted[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(CHECK_IN_PRESS_TIMEOUT_MS).toBeLessThan(10_000);
    // No reply and no log line holds the token.
    expect(JSON.stringify({ reply, lines })).not.toContain(TARGET.token);
  });

  it("says the text key for each key other than 1, and posts nothing", async () => {
    for (const digits of ["2", "0", "#", "", undefined]) {
      const { ports, posted } = portsOf(answered(200, { ok: true }));
      const reply = await checkInPressFunction(ports, { ...PRESS, Digits: digits });
      expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.key));
      expect(posted).toEqual([]);
    }
  });

  it("says the text refused for a bad id, a copy with no intake, a refusal, a server fault and a failed post", async () => {
    for (const params of [{ ...PRESS, checkin: "" }, { ...PRESS, checkin: "a b" }, { ...PRESS, copy: undefined }, { ...PRESS, copy: "x".repeat(65) }, { ...PRESS, copy: "slot-c" }]) {
      const { ports, posted } = portsOf(answered(200, { ok: true }));
      expect((await checkInPressFunction(ports, params)).body).toContain(said(CHECK_IN_PRESS_TEXTS.refused));
      expect(posted).toEqual([]);
    }
    const failures: (() => Promise<CheckInPressAnswer>)[] = [
      answered(200, { ok: false, message: "The intake did not take the check-in." }),
      answered(200, null),
      answered(401, { ok: true }),
      answered(503, undefined),
      () => Promise.reject(new Error("fetch failed")),
      () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError("Unexpected token")) }),
    ];
    for (const answer of failures) {
      const { ports, posted, lines } = portsOf(answer);
      const reply = await checkInPressFunction(ports, PRESS);
      expect(reply.body).toContain(said(CHECK_IN_PRESS_TEXTS.refused));
      expect(posted).toHaveLength(1);
      expect(lines).toHaveLength(1);
      expect(JSON.stringify(lines)).not.toContain(TARGET.token);
    }
  });
});
