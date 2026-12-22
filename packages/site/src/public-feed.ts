/**
 * The page of the public feed. It reads the public feed of the alert runtime on this computer every 30 seconds, and when the page
 * comes back into view. It draws each live incident on a globe or on the flat map, and in a list.
 *
 * The page is a reader of the feed `alerts-feed/1`. It gets no person, no place and no level. Thus the colors tell the
 * severity of the source. The page keeps the feed between two reads. After a failed read, the page shows the kept feed
 * with its time, and the shared error view tells the failure.
 *
 * The page sends each request to the origin of the page only. Each request has the trace of its refresh, so the spans
 * of the runtime join it.
 */

import { NO_FEEDS, type Category, type Feeds } from "@mark1russell7/alerts";
import { callTrace, type CallTrace } from "@mark1russell7/otel-ts/call-trace";
import { errorView } from "@mark1russell7/otel-ts/error-view";
import { byId, h, setupTheme } from "@mark1russell7/site-pages/chrome";
import { publicIncidents, publicPayload, publicSentence, CATEGORY_WORDS, categoryCounts, drawPublicList, ofCategory, severityTitle, type PublicIncident } from "./public-feed-view.ts";
import { ABSENT_FEED_TEXT, FEED_PATH, readFeeds, WHOLE_FEED_EVERY_MS } from "./feed-read.ts";
import { loadGlobe } from "./globe-load.ts";
import { readLine, READ_EVERY_MS } from "./map-read.ts";
import { drawMapView, drawStatusLegend, drawUnshaped } from "./map-view.ts";
import { readErrorOptions, readErrorRecord, reportAddress } from "./read-error.ts";

setupTheme(byId<HTMLButtonElement>("theme"), "theme");

const mapBox = byId("map");
const list = byId("incidents");
const legend = byId("legend");
const unshaped = byId("unshaped");
const problem = byId("problem");
const line = byId("read");
const sum = byId("sum");
const topics = byId("topics");

/** The feed that the page keeps between two reads. */
let kept: Feeds = NO_FEEDS;
/** The live incidents of the kept feed. */
let incidents: readonly PublicIncident[] = [];
/** The topic that the person selects, or undefined for each topic. */
let topic: Category | undefined;
let selected: string | undefined;
let lastGood: number | undefined;
/** The time of the last read of the whole feed. */
let wholeAt = -Infinity;
let reading = false;
/** The words of the failure that the error view shows, or undefined after a good read. */
let shownProblem: string | undefined;

const time = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayTime = (at: number): string => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

const globe = loadGlobe(
  { box: byId("globe"), tools: byId("globe-tools"), words: byId("words"), whole: byId<HTMLButtonElement>("whole") },
  (anchor) => {
    selected = anchor;
    draw(false);
  },
  { title: severityTitle },
  () => {
    draw(false);
  },
);

/** This function selects an incident of the list or of the flat map. A second selection of the incident removes the selection. */
function select(anchor: string): void {
  // The new draw replaces the button, so the focus goes to the new button of the same incident.
  const box = document.activeElement?.closest("#map, #incidents");
  selected = selected === anchor ? undefined : anchor;
  draw(true);
  if (box instanceof HTMLElement) box.querySelector<HTMLElement | SVGElement>(`[data-anchor="${CSS.escape(anchor)}"]`)?.focus();
}

/** This function draws the buttons of the topics. A feed with one topic or none has no buttons. */
function drawTopics(): void {
  const counts = categoryCounts(incidents);
  if (topic !== undefined && !counts.some(([category]) => category === topic)) topic = undefined;
  topics.hidden = counts.length < 2;
  const focused = topics.contains(document.activeElement) ? document.activeElement?.getAttribute("data-topic") : null;
  const button = (category: Category | undefined, count: number): HTMLElement => {
    const element = h(
      "button",
      { type: "button", "data-topic": category ?? "all", "aria-pressed": topic === category ? "true" : "false" },
      `${category === undefined ? "All" : CATEGORY_WORDS[category]} ${String(count)}`,
    );
    element.addEventListener("click", () => {
      topic = category;
      drawTopics();
      draw(false);
    });
    return element;
  };
  topics.replaceChildren(button(undefined, incidents.length), ...counts.map(([category, count]) => button(category, count)));
  if (focused !== null && focused !== undefined) topics.querySelector<HTMLElement>(`[data-topic="${focused}"]`)?.focus();
}

/** This function draws the map and the list. With `move`, the camera of the globe goes to the selected incident. */
function draw(move: boolean): void {
  if (lastGood === undefined) return;
  const shown = ofCategory(incidents, topic);
  if (selected !== undefined && !shown.some((incident) => incident.map.anchor === selected)) selected = undefined;
  const payload = publicPayload(kept.at, shown);
  const onGlobe = globe.show(payload, selected, move);
  mapBox.hidden = onGlobe;
  mapBox.replaceChildren(...(onGlobe ? [] : [drawMapView(payload.view, { title: severityTitle, ...(selected === undefined ? {} : { selected }), select })]));
  drawStatusLegend(legend, payload.view);
  list.replaceChildren(drawPublicList(shown, selected, select, dayTime));
  const codes = drawUnshaped(payload.view);
  unshaped.replaceChildren(...(codes === null ? [] : [codes]));
}

/** This function shows the error view of a failed read, or removes it after a good read. A failure with the same words keeps the view. */
function showProblem(text: string | undefined, call: CallTrace): void {
  problem.hidden = text === undefined;
  if (text === shownProblem) return;
  shownProblem = text;
  if (text === undefined) {
    problem.replaceChildren();
    return;
  }
  const view = errorView(readErrorRecord({ text, path: FEED_PATH, page: location.pathname, from: call.context }), readErrorOptions(undefined));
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
    // One trace for each refresh: each read sends its traceparent, so the runtime joins the trace, and a failed read has its id.
    const call = callTrace();
    const get = (path: string): Promise<Response> => fetch(path, { cache: "no-store", credentials: "same-origin", headers: call.headers });
    const now = Date.now();
    const whole = now - wholeAt >= WHOLE_FEED_EVERY_MS;
    const read = await readFeeds(get, kept, whole);
    const text = read.absent ? ABSENT_FEED_TEXT : read.text;
    if (text === undefined) {
      kept = read.kept;
      lastGood = Date.now();
      if (whole) wholeAt = now;
      incidents = publicIncidents(kept);
      const sentence = publicSentence(incidents);
      if (sum.textContent !== sentence) sum.textContent = sentence;
      drawTopics();
      draw(false);
    }
    showProblem(text, call);
    line.textContent = readLine(lastGood, text !== undefined, time);
  } finally {
    reading = false;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
setInterval(() => void refresh(), READ_EVERY_MS);
void refresh();
