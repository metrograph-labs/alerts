import { machineProblems, replay } from "@mark1russell7/algebra";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import {
  agreedAt,
  CHECK_IN_CODE_TEXT,
  CHECK_IN_LINK_TITLE,
  CHECK_IN_PRESS_TEXT,
  CHECK_IN_RECEIPT_TIME,
  CHECK_IN_MACHINE,
  CHECK_IN_SYSTEM,
  checkInDrillGaps,
  checkInInterval,
  checkInPlan,
  checkInProblems,
  consentProblems,
  contactMessage,
  contactPerson,
  DEFAULT_CHECK_IN_SCHEDULE,
  reminderMessage,
  scheduleProblems,
  type CheckInConfig,
  type CheckInContext,
  type CheckInInput,
  type CheckInPlan,
  type CheckInRecord,
} from "./checkin.ts";
import { CONFIG_FORMAT, loadConfig, type AlertConfig, type SecretLookup } from "./config.ts";
import type { ChannelDescriptor, ChannelId, Delivery, EscalationPolicy, Instant, PersonId, PlaceId, QuietWindow } from "./contracts.ts";
import type { DrillConfig } from "./drill.ts";
import { checkInAnchor, messageKey } from "./ids.ts";
import { alertConfigSchema, checkInConfigSchema, messageSchema, parseConfig } from "./schemas.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2025-11-14T22:00:00Z, a Friday.
const T0 = 1_763_157_600_000;
const person = "person-1" as PersonId;
const push = "push" as ChannelId;
const sms = "sms" as ChannelId;
const voice = "voice" as ChannelId;
const email = "email" as ChannelId;

// The reminder steps of the check-in: a push at once, a text after 10 minutes, a call after 20 minutes.
const steps = [
  { channel: push, at: 0 },
  { channel: sms, at: 10 * MINUTE },
  { channel: voice, at: 20 * MINUTE },
];
const about = { system: CHECK_IN_SYSTEM, id: "daily" };
const POLICIES: readonly EscalationPolicy[] = [
  { level: "urgent", steps: [{ channel: push, at: 0 }], exhaustedAfter: 30 * MINUTE },
  { level: "life-safety", steps: [{ channel: push, at: 0 }], exhaustedAfter: 30 * MINUTE },
  { level: "urgent", about, steps, exhaustedAfter: 30 * MINUTE },
  { level: "life-safety", about, steps, exhaustedAfter: 30 * MINUTE },
];

// Made-up contacts. Contact A agreed. Contact B did not agree, thus it gets nothing.
const CONFIG: CheckInConfig = {
  id: "daily",
  person,
  name: "Person One",
  zone: "America/New_York",
  code: { secret: "CHECKIN_CODE" },
  contacts: [
    { id: "contact-a", channel: email, address: { to: "contact-a@example.com" }, agreed: { at: "2025-11-01T12:00:00Z", way: "written", words: "check-in-contact/1" } },
    { id: "contact-b", channel: sms, address: { to: "+15555550100" } },
  ],
};

// The due time of the first cycle, and the end of its cancel window: the last step at 20 minutes, then 15 minutes.
const DUE = T0 + 24 * HOUR;
const TELL = DUE + 35 * MINUTE;

const input = (extra: Partial<CheckInInput> = {}): CheckInInput => ({ config: CONFIG, policies: POLICIES, since: T0, checkIns: [], deliveries: [], now: T0, ...extra });

// The ledger rows of the reminder steps of the first cycle, each at its due time.
function reminders(start = T0, due = DUE, count = 3, episode = 0): Delivery[] {
  const incident = checkInAnchor({ checkIn: "daily", at: start, kind: "cycle" });
  return steps.slice(0, count).map((step, index) => ({
    key: messageKey({ incident, level: "urgent", person, step: index, episode }),
    incident,
    level: "urgent",
    person,
    channel: step.channel,
    step: index,
    at: due + step.at,
  }));
}

function told(contact: string, at: Instant, start = T0, step = 0): Delivery {
  const incident = checkInAnchor({ checkIn: "daily", at: start, kind: "cycle" });
  const to = contactPerson("daily", contact);
  return { key: messageKey({ incident, level: "urgent", person: to, step }), incident, level: "urgent", person: to, channel: email, step, at };
}

const tap = (at: Instant, duress?: true): CheckInRecord => ({ checkIn: "daily", at, via: "ui", ...(duress === undefined ? {} : { duress }) });

function replays(plan: CheckInPlan): void {
  expect(replay(CHECK_IN_MACHINE, plan.transitions)).toEqual([]);
}

describe("the check-in machine", () => {
  it("is a machine document with no problem", () => {
    expect(machineProblems(CHECK_IN_MACHINE)).toEqual([]);
  });
});

describe("checkInInterval", () => {
  it("gives the interval of each level, and a level with no entry takes the level below it", () => {
    expect(checkInInterval(DEFAULT_CHECK_IN_SCHEDULE, "calm")).toBe(24 * HOUR);
    expect(checkInInterval(DEFAULT_CHECK_IN_SCHEDULE, "digest")).toBe(24 * HOUR);
    expect(checkInInterval(DEFAULT_CHECK_IN_SCHEDULE, "notice")).toBe(24 * HOUR);
    expect(checkInInterval(DEFAULT_CHECK_IN_SCHEDULE, "urgent")).toBe(3 * HOUR);
    expect(checkInInterval(DEFAULT_CHECK_IN_SCHEDULE, "life-safety")).toBe(HOUR);
    expect(checkInInterval({ calm: 12 * HOUR, notice: 6 * HOUR }, "life-safety")).toBe(6 * HOUR);
  });
});

describe("checkInPlan: the due time", () => {
  it("waits for the calm interval, and wakes at the due time", () => {
    const plan = checkInPlan(input({ now: T0 + HOUR }));
    expect(plan).toMatchObject({ state: "waiting", reminders: [], contacts: [], wakeAt: DUE, dry: true });
    expect(plan.cycle).toMatchObject({ start: T0, due: DUE, risk: "calm", level: "urgent", cause: "schedule", episode: 0 });
  });

  it("gives a shorter interval under a warning, and the level life-safety in a life-safety event", () => {
    const urgent = checkInPlan(input({ risk: [{ level: "urgent", from: T0 + 2 * HOUR }], now: T0 + 3 * HOUR }));
    expect(urgent.cycle).toMatchObject({ due: T0 + 5 * HOUR, risk: "urgent", level: "urgent", interval: 3 * HOUR });
    const severe = checkInPlan(input({ risk: [{ level: "urgent", from: T0 }, { level: "life-safety", from: T0 + HOUR }], now: T0 + HOUR }));
    expect(severe.cycle).toMatchObject({ due: T0 + 2 * HOUR, risk: "life-safety", level: "life-safety" });
    // A span that ended before the start of the cycle does not count.
    const over = checkInPlan(input({ risk: [{ level: "life-safety", from: T0 - 2 * HOUR, to: T0 - HOUR }], now: T0 }));
    expect(over.cycle).toMatchObject({ due: DUE, risk: "calm" });
  });

  it("moves a due time in the quiet window to its end, except in a life-safety event", () => {
    // DUE is 17:00 in New York. A quiet window from 16:00 to 19:00 moves it to 19:00.
    const quiet: QuietWindow = { zone: "America/New_York", start: "16:00", end: "19:00" };
    const plan = checkInPlan(input({ quiet, now: T0 }));
    expect(plan.cycle).toMatchObject({ due: DUE + 2 * HOUR, cause: "quiet" });
    const severe = checkInPlan(input({ quiet, risk: [{ level: "life-safety", from: DUE - HOUR }], now: DUE - HOUR }));
    expect(severe.cycle).toMatchObject({ due: DUE, cause: "schedule", level: "life-safety" });
  });

  it("starts each cycle at the last check-in", () => {
    const plan = checkInPlan(input({ checkIns: [tap(T0 + 5 * HOUR), tap(T0 + 2 * HOUR)], now: T0 + 6 * HOUR }));
    expect(plan.cycle).toMatchObject({ start: T0 + 5 * HOUR, due: T0 + 29 * HOUR });
    expect(plan.cycle.anchor).toBe(checkInAnchor({ checkIn: "daily", at: T0 + 5 * HOUR, kind: "cycle" }));
    replays(plan);
  });
});

describe("checkInPlan: the ladder", () => {
  it("sends the reminder steps of the check-in policy of the person at their times", () => {
    const first = checkInPlan(input({ now: DUE }));
    expect(first.state).toBe("reminding");
    expect(first.reminders.map((send) => [send.step, send.channel])).toEqual([[0, push]]);
    expect(first.wakeAt).toBe(DUE + 10 * MINUTE);
    const later = checkInPlan(input({ deliveries: reminders(T0, DUE, 1), now: DUE + 20 * MINUTE }));
    expect(later.state).toBe("grace");
    expect(later.reminders.map((send) => send.step)).toEqual([1, 2]);
    expect(later.tellAt).toBe(TELL);
    expect(later.contacts).toEqual([]);
    replays(later);
  });

  it("gives 4 reminders of a policy with 3 pushes and a call, then the cancel window of 15 minutes (AL-273)", () => {
    // The reminder policy of the drill: a push at once, after 10 and after 20 minutes, a call after 30 minutes.
    const ladder = [
      { channel: push, at: 0 },
      { channel: push, at: 10 * MINUTE },
      { channel: push, at: 20 * MINUTE },
      { channel: voice, at: 30 * MINUTE },
    ];
    const policies: readonly EscalationPolicy[] = [
      ...POLICIES.filter((policy) => policy.about === undefined),
      { level: "urgent", about, steps: ladder, exhaustedAfter: 45 * MINUTE },
      { level: "life-safety", about, steps: ladder, exhaustedAfter: 45 * MINUTE },
    ];
    const incident = checkInAnchor({ checkIn: "daily", at: T0, kind: "cycle" });
    const sent = (count: number): Delivery[] =>
      ladder.slice(0, count).map((step, index) => ({ key: messageKey({ incident, level: "urgent", person, step: index, episode: 0 }), incident, level: "urgent", person, channel: step.channel, step: index, at: DUE + step.at }));
    const at = (count: number, now: Instant): CheckInPlan => checkInPlan(input({ policies, deliveries: sent(count), now }));
    // Each step comes at its time, and the plan wakes at the next step.
    for (const [index, step] of ladder.entries()) {
      const plan = at(index, DUE + step.at);
      expect(plan.reminders.map((send) => [send.step, send.channel])).toEqual([[index, step.channel]]);
      expect(plan.contacts).toEqual([]);
      if (index < ladder.length - 1) expect(plan.wakeAt).toBe(DUE + ladder[index + 1]!.at);
    }
    // After the call, the cancel window runs for 15 minutes. Then each agreed contact gets the message.
    const window = at(4, DUE + 30 * MINUTE);
    expect(window.state).toBe("grace");
    expect(window.tellAt).toBe(DUE + 45 * MINUTE);
    expect(at(4, DUE + 44 * MINUTE).contacts).toEqual([]);
    const tell = at(4, DUE + 45 * MINUTE);
    expect(tell.state).toBe("told");
    expect(tell.contacts.map((send) => send.contact)).toEqual(["contact-a"]);
    replays(tell);
    // A check-in in the cancel window stops the ladder: no contact gets a message.
    const tapped = checkInPlan(input({ policies, deliveries: sent(4), checkIns: [tap(DUE + 40 * MINUTE)], now: DUE + 45 * MINUTE }));
    expect(tapped.contacts).toEqual([]);
    expect(tapped.state).not.toBe("told");
  });

  it("tells each agreed contact after the cancel window, with the time of the last check-in", () => {
    const plan = checkInPlan(input({ checkIns: [tap(T0 - HOUR)], since: T0 - 2 * HOUR, deliveries: reminders(T0 - HOUR, DUE - HOUR), now: TELL - HOUR }));
    expect(plan.state).toBe("told");
    expect(plan.refused).toEqual(["contact-b"]);
    expect(plan.contacts).toHaveLength(1);
    const [send] = plan.contacts;
    expect(send).toMatchObject({ contact: "contact-a", channel: email, kind: "missed", step: 0, level: "urgent", last: T0 - HOUR, at: DUE - HOUR });
    const message = contactMessage(CONFIG, send!);
    expect(message.title).toBe("Missed check-in");
    // T0 - 1 h is 16:00 in New York, and the due time is 16:00 on the next day.
    expect(message.body).toContain("The last check-in was at 14 Nov 2025, 16:00");
    expect(message.body).toContain("Person One did not check in");
    replays(plan);
  });

  it("marks each message of a drill check-in as a drill, and asks the contacts for no action (AL-68-drill)", () => {
    const drill = { ...CONFIG, drill: true };
    const plan = checkInPlan(input({ checkIns: [tap(T0 - HOUR)], since: T0 - 2 * HOUR, deliveries: reminders(T0 - HOUR, DUE - HOUR), now: TELL - HOUR }));
    for (const kind of ["missed", "duress", "clear"] as const) {
      const message = contactMessage(drill, { ...plan.contacts[0]!, kind });
      expect(message.title.startsWith("Drill: ")).toBe(true);
      expect(message.body.startsWith("This is a drill of the check-in service. ")).toBe(true);
      expect(message.body).not.toMatch(/Try to call|Get help/u);
      expect(message.body).toContain("You agreed to get it.");
    }
    expect(contactMessage(drill, plan.contacts[0]!).body).toContain("No action is needed.");
    const due = checkInPlan(input({ now: DUE + MINUTE }));
    const reminder = reminderMessage(drill, due, due.reminders[0]!);
    expect(reminder.title).toBe("Drill: check in now");
    expect(reminder.body.startsWith("This is a drill of the check-in service. Your check-in was due at")).toBe(true);
    expect(reminderMessage(CONFIG, due, due.reminders[0]!).title).toBe("Check in now");
    // With a check-in link, the reminder holds it as its URL, with the title of a button (AL-273).
    const linked = reminderMessage(CONFIG, due, due.reminders[0]!, "https://intake.example.net/checkin#token=t&checkin=daily");
    expect(linked).toMatchObject({ url: "https://intake.example.net/checkin#token=t&checkin=daily", urlTitle: CHECK_IN_LINK_TITLE });
    expect(linked.body.endsWith("Open the link to check in.")).toBe(true);
    expect(linked.key).toBe(reminderMessage(CONFIG, due, due.reminders[0]!).key);
    expect(reminderMessage(CONFIG, due, due.reminders[0]!)).not.toHaveProperty("url");
    // A check-in with no code gets the press of the key 1 (AL-273). A check-in with a code or a duress code gets none.
    const { code: _code, duress: _duress, ...open } = CONFIG;
    expect(reminderMessage(CONFIG, due, due.reminders[0]!)).not.toHaveProperty("press");
    expect(reminderMessage({ ...open, duress: { code: { secret: "CHECKIN_DURESS" } } }, due, due.reminders[0]!)).not.toHaveProperty("press");
    const pressed = reminderMessage(open, due, due.reminders[0]!);
    expect(pressed.press).toEqual({ text: CHECK_IN_PRESS_TEXT, about: { system: CHECK_IN_SYSTEM, id: CONFIG.id } });
    expect(messageSchema.safeParse(pressed).success).toBe(true);
    expect(pressed.key).toBe(reminderMessage(CONFIG, due, due.reminders[0]!).key);
    // With `keypad`, the press asks for the code. The text is the same with a duress code and without one.
    const coded = reminderMessage({ ...CONFIG, keypad: true }, due, due.reminders[0]!);
    expect(coded.press).toEqual({ text: CHECK_IN_CODE_TEXT, about: { system: CHECK_IN_SYSTEM, id: CONFIG.id }, code: true });
    expect(messageSchema.safeParse(coded).success).toBe(true);
    expect(reminderMessage({ ...CONFIG, keypad: true, duress: { code: { secret: "CHECKIN_DURESS" } } }, due, due.reminders[0]!)).toEqual(coded);
    expect(checkInConfigSchema.safeParse({ ...CONFIG, keypad: true }).success).toBe(true);
    expect(checkInConfigSchema.safeParse(drill).success).toBe(true);
    expect(checkInConfigSchema.safeParse({ ...CONFIG, drill: "yes" }).success).toBe(false);
  });

  it("asks a contact for an acknowledgment in a drill with a receipt, and the message expires after 5 minutes", () => {
    const drill: CheckInConfig = { ...CONFIG, drill: true, receipt: true };
    const now = TELL - HOUR;
    const facts = { checkIns: [tap(T0 - HOUR)], since: T0 - 2 * HOUR, deliveries: reminders(T0 - HOUR, DUE - HOUR), now };
    const [send] = checkInPlan(input({ ...facts, config: drill })).contacts;
    expect(send).toMatchObject({ kind: "missed", level: "life-safety", expires: now + CHECK_IN_RECEIPT_TIME });
    const message = contactMessage(drill, send!);
    expect(message).toMatchObject({ level: "life-safety", expires: now + 5 * MINUTE });
    expect(message.title).toBe("Drill: Missed check-in");
    expect(message.body).toContain("Acknowledge this message. No other action is needed.");
    expect(messageSchema.safeParse(message).success).toBe(true);
    // The message of the check-in after the miss asks for nothing, and it has the usual level.
    const told: Delivery = { key: send!.key, incident: send!.incident, level: "life-safety", person: send!.person, channel: email, step: 0, at: now };
    const after = checkInPlan(input({ ...facts, config: drill, checkIns: [tap(T0 - HOUR), tap(now + MINUTE)], deliveries: [...facts.deliveries, told], now: now + 2 * MINUTE })).contacts;
    expect(after.map((entry) => [entry.kind, entry.level, entry.expires])).toEqual([["clear", "urgent", undefined]]);
    // A drill with no receipt keeps the level of the cycle and has no expiry.
    const usual = checkInPlan(input({ ...facts, config: { ...CONFIG, drill: true } })).contacts[0];
    expect(usual).toMatchObject({ level: "urgent" });
    expect(usual).not.toHaveProperty("expires");
  });

  it("waits for the full cancel window after the first accepted reminder", () => {
    // Only the call reached the person, at 30 minutes after a retry. The window ends 15 minutes after it.
    const late = [{ ...reminders()[2]!, at: DUE + 30 * MINUTE }];
    expect(checkInPlan(input({ deliveries: late, now: TELL })).state).toBe("grace");
    const plan = checkInPlan(input({ deliveries: late, now: DUE + 45 * MINUTE }));
    expect(plan.tellAt).toBe(DUE + 45 * MINUTE);
    expect(plan.contacts).toHaveLength(1);
  });

  it("holds the cycle when no reminder reached the person: a down channel is not a missed check-in", () => {
    const plan = checkInPlan(input({ now: TELL + HOUR }));
    expect(plan).toMatchObject({ state: "held", held: "no-reminder", contacts: [] });
    expect(plan.tellAt).toBeUndefined();
    replays(plan);
    // The first accepted reminder starts the cancel window.
    const reached = checkInPlan(input({ deliveries: [{ ...reminders()[0]!, at: TELL + HOUR }], now: TELL + HOUR + 15 * MINUTE }));
    expect(reached.state).toBe("told");
    replays(reached);
  });

  it("does not send again a message that the ledger has", () => {
    const plan = checkInPlan(input({ deliveries: [...reminders(), told("contact-a", TELL)], now: TELL + MINUTE }));
    expect(plan.state).toBe("told");
    expect(plan.contacts).toEqual([]);
  });

  it("waits for the rank of the copy before a message to a contact", () => {
    // The end of the cancel window is the same for each copy. A copy of rank 1 waits 2 minutes more.
    const plan = checkInPlan(input({ deliveries: reminders(), rank: 1, rankDelay: 2 * MINUTE, now: TELL + 3 * MINUTE }));
    expect(plan.tellAt).toBe(TELL);
    expect(plan.contacts).toHaveLength(1);
    const early = checkInPlan(input({ deliveries: reminders(), rank: 1, rankDelay: 2 * MINUTE, now: TELL + MINUTE }));
    expect(early.state).toBe("told");
    expect(early.contacts).toEqual([]);
    expect(early.wakeAt).toBe(TELL + 2 * MINUTE);
  });
});

describe("checkInPlan: a check-in", () => {
  it("ends the cycle in the cancel window: the reminders become cancels, and no contact gets a message", () => {
    const deliveries = reminders();
    const plan = checkInPlan(input({ deliveries, checkIns: [tap(DUE + 30 * MINUTE)], now: DUE + 40 * MINUTE }));
    expect(plan.state).toBe("waiting");
    expect(plan.cycle.start).toBe(DUE + 30 * MINUTE);
    expect(plan.cancels.map((delivery) => delivery.key)).toEqual(deliveries.map((delivery) => delivery.key));
    expect(plan.contacts).toEqual([]);
    expect(plan.transitions.filter((transition) => transition.to === "closed")).toHaveLength(1);
    replays(plan);
  });

  it("tells each told contact that the person checked in", () => {
    const deliveries = [...reminders(), told("contact-a", TELL)];
    const plan = checkInPlan(input({ deliveries, checkIns: [tap(TELL + HOUR)], now: TELL + HOUR }));
    expect(plan.contacts.map((send) => [send.contact, send.kind, send.step])).toEqual([["contact-a", "clear", 1]]);
    expect(contactMessage(CONFIG, plan.contacts[0]!).title).toBe("Check-in received");
    replays(plan);
    // The clear goes one time.
    expect(checkInPlan(input({ deliveries: [...deliveries, told("contact-a", TELL + HOUR, T0, 1)], checkIns: [tap(TELL + HOUR)], now: TELL + HOUR + MINUTE })).contacts).toEqual([]);
  });
});

describe("checkInPlan: a down check-in path", () => {
  it("moves the due time to the end of the span plus the resume time, with no message to a contact", () => {
    const deliveries = reminders(T0, DUE, 1);
    const down = [{ from: DUE + 5 * MINUTE, to: DUE + HOUR }];
    const plan = checkInPlan(input({ deliveries, down, now: DUE + HOUR + 10 * MINUTE }));
    expect(plan.cycle).toMatchObject({ due: DUE + 90 * MINUTE, cause: "down", episode: 1 });
    expect(plan.state).toBe("waiting");
    expect(plan.contacts).toEqual([]);
    expect(plan.cancels.map((delivery) => delivery.key)).toEqual(deliveries.map((delivery) => delivery.key));
    replays(plan);
    // The new episode gets new keys, and the reminder tells of the down span.
    const resumed = checkInPlan(input({ deliveries, down, now: DUE + 90 * MINUTE }));
    expect(resumed.reminders).toHaveLength(1);
    expect(resumed.reminders[0]!.episode).toBe(1);
    expect(reminderMessage(CONFIG, resumed, resumed.reminders[0]!).body).toContain("The check-in service was down");
  });

  it("holds the cycle while the span is open, and sends nothing", () => {
    const plan = checkInPlan(input({ deliveries: reminders(), down: [{ from: DUE + 30 * MINUTE }], now: TELL + HOUR }));
    expect(plan).toMatchObject({ state: "held", held: "down", reminders: [], contacts: [] });
    expect(plan.cycle.due).toBeUndefined();
    replays(plan);
  });

  it("ignores a short span that ends before the due time less the resume time", () => {
    const plan = checkInPlan(input({ down: [{ from: T0 + HOUR, to: T0 + 2 * HOUR }], now: T0 + 3 * HOUR }));
    expect(plan.cycle).toMatchObject({ due: DUE, cause: "schedule", episode: 0 });
  });

  it("keeps a told cycle told: a span after the message does not take it back", () => {
    const plan = checkInPlan(input({ deliveries: [...reminders(), told("contact-a", TELL)], down: [{ from: TELL + MINUTE }], now: TELL + HOUR }));
    expect(plan.state).toBe("told");
  });
});

describe("checkInPlan: consent and duress", () => {
  it("refuses a contact with no agreement, an agreement of a bad form, or an agreement after now", () => {
    expect(agreedAt(CONFIG.contacts[0]!, T0)).toBe(true);
    expect(agreedAt(CONFIG.contacts[1]!, T0)).toBe(false);
    expect(agreedAt({ agreed: { at: "2025-11-01", way: "written", words: "check-in-contact/1" } }, T0)).toBe(false);
    expect(agreedAt({ agreed: { at: "2099-01-01T00:00:00Z", way: "spoken", words: "check-in-contact/1" } }, T0)).toBe(false);
    expect(consentProblems({ at: "2025-11-01", way: "written", words: "other/1" })).toHaveLength(2);
  });

  it("sends a silent message to the duress list at once, and the cycle looks the same as after a usual check-in", () => {
    const config: CheckInConfig = { ...CONFIG, duress: { code: { secret: "CHECKIN_DURESS" } } };
    const usual = checkInPlan(input({ config, checkIns: [tap(T0 + HOUR)], now: T0 + HOUR }));
    const duress = checkInPlan(input({ config, checkIns: [tap(T0 + HOUR, true)], now: T0 + HOUR }));
    expect({ state: duress.state, cycle: duress.cycle, reminders: duress.reminders }).toEqual({ state: usual.state, cycle: usual.cycle, reminders: usual.reminders });
    expect(usual.contacts).toEqual([]);
    expect(duress.contacts.map((send) => [send.contact, send.kind, send.level])).toEqual([["contact-a", "duress", "life-safety"]]);
    const message = contactMessage(config, duress.contacts[0]!);
    expect(message.title).toBe("Silent alarm");
    expect(message.body).toContain("Do not reply");
    // No clear follows a duress check-in, also after a missed check-in.
    const after = checkInPlan(input({ config, deliveries: [...reminders(), told("contact-a", TELL)], checkIns: [tap(TELL + HOUR, true)], now: TELL + HOUR }));
    expect(after.contacts.map((send) => send.kind)).toEqual(["duress"]);
  });
});

describe("checkInPlan: the dry mode and the totality", () => {
  it("is dry by default, and live only with live true", () => {
    expect(checkInPlan(input()).dry).toBe(true);
    expect(checkInPlan(input({ config: { ...CONFIG, live: true } })).dry).toBe(false);
  });

  it("gives a plan that replays at each time of a day, and the same plan for the same input", () => {
    const deliveries = [...reminders(), told("contact-a", TELL)];
    const down = [{ from: DUE - 2 * HOUR, to: DUE - HOUR }];
    for (let at = T0; at <= TELL + 2 * HOUR; at += 7 * MINUTE) {
      const plan = checkInPlan(input({ deliveries: deliveries.filter((delivery) => delivery.at <= at), down, checkIns: at > TELL + HOUR ? [tap(TELL + HOUR)] : [], now: at }));
      replays(plan);
      expect(checkInPlan(input({ deliveries: deliveries.filter((delivery) => delivery.at <= at), down, checkIns: at > TELL + HOUR ? [tap(TELL + HOUR)] : [], now: at }))).toEqual(plan);
    }
  });
});

describe("checkInPlan on the test clock", () => {
  it("reminds, tells the contact, then clears after the check-in", async () => {
    const clock = fakeClock(T0);
    const ledger: Delivery[] = [];
    const checkIns: CheckInRecord[] = [];
    const sent: Array<[string, number]> = [];
    // A small runtime: it sends the due reminders and messages, writes them to the ledger and waits for wakeAt.
    const tick = (): void => {
      const plan = checkInPlan(input({ checkIns, deliveries: ledger, now: clock.now() }));
      for (const send of plan.reminders) {
        const message = reminderMessage(CONFIG, plan, send);
        sent.push([`remind ${String(send.step)}`, clock.now()]);
        ledger.push({ key: message.key, incident: send.incident, level: send.level, person, channel: send.channel, step: send.step, at: clock.now() });
      }
      for (const send of plan.contacts) {
        sent.push([`${send.kind} ${send.contact}`, clock.now()]);
        ledger.push({ key: send.key, incident: send.incident, level: send.level, person: send.person, channel: send.channel, step: send.step, at: clock.now() });
      }
      if (plan.wakeAt !== undefined) clock.after(plan.wakeAt - clock.now(), tick);
    };
    tick();
    await clock.advance(25 * HOUR);
    checkIns.push(tap(clock.now()));
    tick();
    await clock.advance(MINUTE);
    expect(sent).toEqual([
      ["remind 0", DUE],
      ["remind 1", DUE + 10 * MINUTE],
      ["remind 2", DUE + 20 * MINUTE],
      ["missed contact-a", TELL],
      ["clear contact-a", T0 + 25 * HOUR],
    ]);
  });
});

describe("checkInProblems", () => {
  const channels: ChannelDescriptor[] = [push, sms, voice, email].map((id) => ({ id, title: id, dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }));
  const context: CheckInContext = { channels, policies: POLICIES, personChannels: new Set([push, sms, voice]) };

  it("finds no problem in a good check-in", () => {
    expect(checkInProblems(CONFIG, context)).toEqual([]);
  });

  it("takes the field receipt only on a drill with a contact on a channel that gives an acknowledgment", () => {
    const receipts = (levels: ChannelDescriptor["ackLevels"]): CheckInContext => ({ ...context, channels: channels.map((channel) => (channel.id === email ? { ...channel, ack: "poll" as const, ...(levels === undefined ? {} : { ackLevels: levels }) } : channel)) });
    const drill: CheckInConfig = { ...CONFIG, drill: true, receipt: true };
    expect(checkInConfigSchema.safeParse(drill).success).toBe(true);
    for (const levels of [undefined, ["life-safety"]] as const) expect(checkInProblems(drill, receipts(levels))).toEqual([]);
    for (const none of [context, receipts(["notice"])]) expect(checkInProblems(drill, none)).toEqual(["The check-in daily asks its contacts for an acknowledgment, and no contact uses a channel that gives one."]);
    expect(checkInProblems({ ...CONFIG, receipt: true }, receipts(undefined))).toEqual(["The check-in daily asks its contacts for an acknowledgment, and it is not a drill. Only a drill can have the field receipt."]);
  });

  it("finds a bad zone, a bad schedule, a bad ladder, an unknown person and a missing reminder", () => {
    expect(checkInProblems({ ...CONFIG, zone: "Nowhere/Here" }, context)).toHaveLength(1);
    expect(scheduleProblems({ calm: 24 * HOUR, urgent: 30 * HOUR, "life-safety": MINUTE })).toHaveLength(2);
    expect(checkInProblems({ ...CONFIG, ladder: { grace: 0, resume: -1 } }, context)).toHaveLength(2);
    expect(checkInProblems(CONFIG, { ...context, policies: undefined })).toHaveLength(1);
    expect(checkInProblems(CONFIG, { ...context, policies: [] })).toHaveLength(2);
    expect(checkInProblems(CONFIG, { ...context, personChannels: new Set([push]) })).toHaveLength(4);
  });

  it("finds two contacts with one id, an unknown channel and a bad agreement", () => {
    const [a, b] = CONFIG.contacts;
    const problems = checkInProblems({ ...CONFIG, contacts: [a!, { ...b!, id: "contact-a", channel: "pager" as ChannelId, agreed: { at: "now", way: "written", words: "check-in-contact/1" } }] }, context);
    expect(problems).toHaveLength(3);
  });

  it("finds a live check-in with no agreed contact, and a duress code with no usual code", () => {
    expect(checkInProblems({ ...CONFIG, live: true }, context)).toEqual([]);
    expect(checkInProblems({ ...CONFIG, live: true, contacts: [CONFIG.contacts[1]!] }, context)).toHaveLength(1);
    const { code: _code, ...noCode } = CONFIG;
    expect(checkInProblems({ ...noCode, duress: { code: { secret: "CHECKIN_DURESS" } } }, context)).toHaveLength(1);
    expect(checkInProblems({ ...noCode, keypad: true }, context)).toEqual([`The check-in ${CONFIG.id} asks for a code by the keys of the phone, and it has no usual code.`]);
    expect(checkInProblems({ ...CONFIG, keypad: true }, context)).toEqual([]);
    expect(checkInProblems({ ...CONFIG, duress: { code: { secret: "CHECKIN_CODE" } } }, context)).toHaveLength(1);
    expect(checkInProblems({ ...CONFIG, duress: { code: { secret: "CHECKIN_DURESS" }, contacts: ["contact-z"] } }, context)).toHaveLength(1);
    expect(checkInProblems({ ...CONFIG, duress: { code: { secret: "CHECKIN_DURESS" }, contacts: [] } }, context)).toHaveLength(1);
  });

  it("gives the reminder channels with no drill", () => {
    const drill: DrillConfig = { id: "push-weekly", person, path: { kind: "channel", channel: push }, every: 7 * 24 * HOUR, window: { zone: "America/New_York", start: "11:00", end: "17:00" }, ackWithin: 30 * MINUTE };
    expect(checkInDrillGaps(CONFIG, POLICIES, [])).toEqual([push, sms, voice]);
    expect(checkInDrillGaps(CONFIG, POLICIES, [drill])).toEqual([sms, voice]);
  });
});

describe("check-ins in the configuration", () => {
  const channels: ChannelDescriptor[] = [
    { id: push, title: "push", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 },
    { id: sms, title: "sms", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024, address: [{ name: "to", required: true, pattern: "\\+[0-9]{8,15}", form: "a phone number", optIn: true }] },
    { id: voice, title: "voice", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 },
    { id: email, title: "email", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 },
  ];
  const secrets: Readonly<Record<string, string>> = { CHECKIN_CODE: "fake-code", PERSON_NUMBER: "+15555550101" };
  const store: SecretLookup = (name) => secrets[name];
  const place = "place-1" as PlaceId;
  const config = (checkIns: readonly CheckInConfig[]): AlertConfig => ({
    format: CONFIG_FORMAT,
    places: [{ id: place, label: "Place 1", codes: [{ system: "ugc", code: "ZZC999" }], bufferKm: 0 }],
    people: [{ watch: { person, places: [place], rules: [] } }],
    contacts: [
      { person, channel: push, address: { user: "fake-user" } },
      { person, channel: sms, address: { to: { secret: "PERSON_NUMBER" } } },
      { person, channel: voice, address: { to: "+15555550101" } },
    ],
    policies: POLICIES,
    optIn: [
      { number: { secret: "PERSON_NUMBER" }, at: "2025-11-01T12:00:00Z", way: "written", words: "texts-consent/1" },
      { number: "+15555550100", at: "2025-11-01T12:00:00Z", way: "written", words: "texts-consent/1" },
    ],
    checkIns,
  });

  it("parses in the schema, and loads with the address of each contact", () => {
    expect(alertConfigSchema.safeParse(config([CONFIG])).error?.issues ?? []).toEqual([]);
    expect(checkInConfigSchema.safeParse({ ...CONFIG, extra: true }).success).toBe(false);
    const loaded = loadConfig(config([CONFIG]), channels, store);
    expect(loaded.problems).toEqual([]);
    expect(loaded.checkIns?.get("daily")?.get("contact-b")).toEqual({ to: "+15555550100" });
    expect(loadConfig({ ...config([]), checkIns: undefined } as unknown as AlertConfig, channels, store).checkIns).toBeUndefined();
    // The parse of the text gives the same addresses to the runtime.
    const parsed = parseConfig(JSON.stringify(config([CONFIG])), channels, store);
    expect(parsed.tag === "ok" ? parsed.value.checkIns?.get("daily")?.get("contact-b") : parsed.error).toEqual({ to: "+15555550100" });
    const none = parseConfig(JSON.stringify({ ...config([]), checkIns: undefined }), channels, store);
    expect(none.tag === "ok" ? none.value.checkIns : none.error).toBeUndefined();
  });

  it("needs an email record for a contact on a channel of emails, and no problem holds the address", () => {
    const mails = channels.map((channel) => (channel.id === email ? { ...channel, address: [{ name: "address", required: true, pattern: "[^@]+@[^@]+", form: "an email address", optIn: true }] } : channel));
    const mailed: CheckInConfig = { ...CONFIG, contacts: [{ id: "contact-m", channel: email, address: { address: "Contact-M@example.com" }, agreed: { at: "2025-11-01T12:00:00Z", way: "written", words: "check-in-contact/1" } }] };
    const base = config([mailed]);
    const off = loadConfig(base, mails, store).problems;
    expect(off).toHaveLength(1);
    expect(off[0]).toContain("opt-in list");
    expect(off[0]?.toLowerCase()).not.toContain("contact-m@");
    const listed = loadConfig({ ...base, optIn: [...(base.optIn ?? []), { email: "contact-m@example.com", at: "2025-11-01T12:00:00Z", way: "written", words: "email-consent/1" }] }, mails, store);
    expect(listed.problems).toEqual([]);
    expect(listed.checkIns?.get("daily")?.get("contact-m")).toEqual({ address: "Contact-M@example.com" });
  });

  it("finds two check-ins with one id, a contact off the opt-in list, a bad address and a missing code", () => {
    const off: CheckInConfig = { ...CONFIG, contacts: [CONFIG.contacts[0]!, { id: "contact-b", channel: sms, address: { to: "+15555550199" } }] };
    expect(loadConfig(config([CONFIG, CONFIG]), channels, store).problems).toEqual(["Two check-ins have the id daily."]);
    expect(loadConfig(config([off]), channels, store).problems).toHaveLength(1);
    const bad: CheckInConfig = { ...CONFIG, contacts: [CONFIG.contacts[0]!, { id: "contact-b", channel: sms, address: { to: "not a number" } }] };
    expect(loadConfig(config([bad]), channels, store).problems.length).toBeGreaterThan(0);
    const problems = loadConfig(config([{ ...CONFIG, code: { secret: "NO_SUCH" } }]), channels, store).problems;
    expect(problems).toEqual(["The check-in daily names the secret NO_SUCH for a code, and the secret store has no value for it."]);
    // A code for the keys of the phone has 4 to 10 digits. The problem names the secret, not the code.
    const keypad: CheckInConfig = { ...CONFIG, keypad: true };
    expect(loadConfig(config([keypad]), channels, store).problems).toEqual(["The check-in daily asks for its code by the keys of the phone, and the secret CHECKIN_CODE is not 4 to 10 digits."]);
    for (const [code, count] of [["123", 1], ["1234", 0], ["1234567890", 0], ["12345678901", 1]] as const) {
      expect(loadConfig(config([keypad]), channels, (name) => (name === "CHECKIN_CODE" ? code : store(name))).problems).toHaveLength(count);
    }
    expect(loadConfig(config([{ ...keypad, code: { secret: "NO_SUCH" } }]), channels, store).problems).toHaveLength(1);
    // A problem names ids and no address.
    for (const problem of loadConfig(config([bad, off]), channels, store).problems) expect(problem).not.toContain("+1555");
  });
});
