/**
 * The atlas: one page for the whole system. It shows the bars of the milestones and the public live incidents on a globe.
 * It also shows the health of each source, the calculation of one priority, the setup as a graph and the risk.
 *
 * The build writes the bars of the milestones into the page. The other parts come from the alert runtime on this
 * computer, on the origin of the page. The page names no person and no place, thus a person can show it to others.
 *
 * The reads are the reads of the local page: the map first, and the other routes only after a good map. A failed read
 * of the map shows the shared error view.
 */

import { NO_FEEDS, type Feeds, type HealthPayload, type InterestsPayload, type MapPayload } from "@mark1russell7/alerts";
import { callTrace, type CallTrace } from "@mark1russell7/otel-ts/call-trace";
import { errorView } from "@mark1russell7/otel-ts/error-view";
import { byId, h, setupTheme } from "@mark1russell7/site-pages/chrome";
import { atlasFacts, drawPriority, drawRisk, drawSetup, prioritySteps, publicMap, riskPanel, setupGraph } from "./atlas-view.ts";
import { levelChip, statusChip } from "./draw.ts";
import { readFeeds } from "./feed-read.ts";
import { loadGlobe } from "./globe-load.ts";
import { readHealth } from "./health-read.ts";
import { drawHealth, drawVerdicts, healthPanel, keepHealth, NO_HEALTH, type KeptHealth } from "./health-view.ts";
import { WHOLE_READ_EVERY_MS } from "./history-read.ts";
import { readInterests } from "./interests-read.ts";
import { MAP_PATH, readLine, readMap, READ_EVERY_MS } from "./map-read.ts";
import { drawMapView } from "./map-view.ts";
import { READ_ERROR_SUMMARY, readErrorRecord, reportAddress } from "./read-error.ts";
import type { Get } from "./route-read.ts";
import { timeForm, type TimeForm } from "./scrub.ts";

setupTheme(byId<HTMLButtonElement>("theme"), "theme");

const problem = byId("problem");
const line = byId("read");
const mapBox = byId("map");
const list = byId("incidents");
const feedProblem = byId("feed-problem");
const priority = byId("priority");
const setup = byId("setup");
const riskSum = byId("risk-sum");
const riskBox = byId("risk");
const healthSum = byId("health-sum");
const healthBox = byId("health");

/** The most incidents of the list. The map shows each one. */
const MOST_CARDS = 12;

let live: MapPayload | undefined;
let picture: MapPayload | undefined;
let feeds: Feeds = NO_FEEDS;
let health: KeptHealth = NO_HEALTH;
let interests: InterestsPayload | undefined;
let selected: string | undefined;
let lastGood: number | undefined;
let wholeAt = -Infinity;
let reading = false;
let shownProblem: string | undefined;

const FORMS: Readonly<Record<TimeForm, Intl.DateTimeFormatOptions>> = {
  time: { hour: "2-digit", minute: "2-digit" },
  weekday: { weekday: "short", hour: "2-digit", minute: "2-digit" },
  date: { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" },
};
const day = (at: number): string => new Date(at).toDateString();
const clock = (at: number, present: number): string => new Date(at).toLocaleString(undefined, FORMS[timeForm(at, present, day)]);

const globe = loadGlobe(
  { box: byId("globe"), tools: byId("globe-tools"), words: byId("words"), whole: byId<HTMLButtonElement>("whole") },
  (anchor) => {
    selected = anchor;
    draw(false);
  },
  {},
  () => {
    draw(false);
  },
);

function select(anchor: string): void {
  // The selected incident keeps the focus after the new draw.
  const box = document.activeElement?.closest("#map, #incidents");
  selected = anchor;
  draw(true);
  if (box instanceof HTMLElement) box.querySelector<HTMLElement | SVGElement>(`[data-anchor="${CSS.escape(anchor)}"]`)?.focus();
}

/** This function draws the map, the list of the incidents and the calculation of the selected incident. The first incident is the default. */
function draw(move: boolean): void {
  if (picture === undefined) return;
  const view = picture.view;
  const shown = view.incidents.find((incident) => incident.anchor === selected) ?? view.incidents[0];
  const chosen = shown?.anchor === selected ? selected : undefined;
  const onGlobe = globe.show(picture, chosen, move);
  mapBox.hidden = onGlobe;
  mapBox.replaceChildren(...(onGlobe ? [] : [drawMapView(view, { ...(chosen === undefined ? {} : { selected: chosen }), select })]));
  const cards = view.incidents.slice(0, MOST_CARDS).map((incident) => {
    const card = h(
      "button",
      { type: "button", class: "incident-card atlas-card", "data-anchor": incident.anchor, "aria-pressed": incident === shown ? "true" : "false" },
      h("strong", {}, incident.kind.label),
      statusChip(incident.status),
      levelChip(incident.level),
      h("span", { class: "facts" }, atlasFacts(incident, (at) => clock(at, Date.now()))),
    );
    card.addEventListener("click", () => select(incident.anchor));
    return card;
  });
  const more = view.incidents.length - cards.length;
  list.replaceChildren(...cards, ...(view.incidents.length === 0 ? [h("p", { class: "empty" }, "No live public incident.")] : []), ...(more > 0 ? [h("p", { class: "hint" }, `The map also shows ${String(more)} more.`)] : []));
  priority.replaceChildren(shown === undefined ? h("p", { class: "empty" }, "No live incident to calculate.") : h("div", {}, h("p", { class: "hint" }, `The incident: ${shown.kind.label}.`), drawPriority(prioritySteps(shown, feeds, picture.at ?? Date.now()))));
}

/** This function draws the parts of the present: the sources, the graph of the setup and the risk. */
function drawParts(): void {
  const at = Date.now();
  const panel = healthPanel(health, at, clock);
  healthSum.replaceChildren(...drawVerdicts(panel.verdicts, "p"));
  healthBox.replaceChildren(...drawHealth(panel));
  const payload: HealthPayload | undefined = health.payload;
  setup.replaceChildren(drawSetup(setupGraph(live, payload, interests)));
  if (live === undefined) return;
  const risk = riskPanel(live, feeds);
  riskSum.replaceChildren(...drawVerdicts([risk.verdict], "p"));
  riskBox.replaceChildren(...drawRisk(risk));
}

/** This function shows the error view of a failed read of the map, or removes it after a good read. */
function showProblem(text: string | undefined, call: CallTrace): void {
  problem.hidden = text === undefined;
  if (text === shownProblem) return;
  shownProblem = text;
  if (text === undefined) {
    problem.replaceChildren();
    return;
  }
  const view = errorView(readErrorRecord({ text, path: MAP_PATH, page: location.pathname, from: call.context }), { retry: true, report: "Report", summary: READ_ERROR_SUMMARY });
  view.addEventListener("otel-error-retry", (event) => event.detail.waitUntil(refresh()));
  view.addEventListener("otel-error-report", (event) => {
    window.open(reportAddress(event.detail.record), "_blank", "noopener");
  });
  problem.replaceChildren(view);
}

async function refresh(): Promise<void> {
  if (reading || document.hidden) return;
  reading = true;
  try {
    // One trace for each refresh, as on the local page: each read sends its traceparent, so the runtime joins the trace.
    const call = callTrace();
    const get: Get = (path) => fetch(path, { cache: "no-store", credentials: "same-origin", headers: call.headers });
    const map = await readMap(get);
    if (map.ok) {
      lastGood = Date.now();
      live = map.payload;
      const whole = lastGood - wholeAt >= WHOLE_READ_EVERY_MS;
      const feed = await readFeeds(get, feeds, whole);
      feeds = feed.kept;
      if (whole && feed.text === undefined) wholeAt = lastGood;
      feedProblem.textContent = feed.absent ? "This runtime gives no public feed. Thus the atlas shows no incident." : (feed.text ?? "");
      feedProblem.hidden = feedProblem.textContent === "";
      if (whole || interests === undefined) {
        const read = await readInterests(get);
        if (read.ok) interests = read.payload;
      }
      picture = publicMap(live, feeds);
      draw(false);
      health = keepHealth(health, await readHealth(get), Date.now());
    } else health = keepHealth(health, undefined, Date.now());
    showProblem(map.ok ? undefined : map.text, call);
    line.textContent = readLine(lastGood, !map.ok, (at) => clock(at, Date.now()));
    drawParts();
  } finally {
    reading = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
setInterval(() => void refresh(), READ_EVERY_MS);
void refresh();
