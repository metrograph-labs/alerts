import { byId, copyText, h, setupTheme } from "@mark1russell7/site-pages/chrome";
import { COVERAGE_KINDS, FETCHES, FIRST_FETCH, PEOPLE, PLACES, SOURCES, STEPS } from "./demo.ts";
import { frameMap } from "./demo-map.ts";
import { clock, stepLabel, stepName } from "./explain.ts";
import { loadGlobe } from "./globe-load.ts";
import { drawMapView, drawStatusLegend } from "./map-view.ts";
import { replay } from "./replay.ts";
import { counts, drawIncidents, drawLevels, drawMessage, drawSources } from "./view.ts";

setupTheme(byId<HTMLButtonElement>("theme"), "theme");

const copy = byId<HTMLButtonElement>("copy");
copy.addEventListener("click", () => {
  void copyText(copy, byId("install").textContent ?? "");
});

// The replay runs once, at the load of the page. Each step then only draws its frame.
// The labels count the steps from 1 for the reader. The indexes and `data-step` count from 0.
const frames = replay(STEPS, PEOPLE, PLACES, { sources: SOURCES, fetches: FETCHES, start: FIRST_FETCH, kinds: COVERAGE_KINDS });
// The map of each frame is the payload that the map route of the runtime gives: the core makes it, and the page only draws it.
const maps = frames.map(frameMap);
const last = frames.length - 1;
let index = 0;
let selected: string | undefined;
let timer: number | undefined;

const rail = byId<HTMLOListElement>("rail");
const back = byId<HTMLButtonElement>("back");
const next = byId<HTMLButtonElement>("next");
const play = byId<HTMLButtonElement>("play");
const mapBox = byId("map");

// The map is a globe when the browser has WebGL 2. A pick on the globe selects its incident, and a pick on no incident selects nothing.
// The made-up world has only four zones, so the map also shows the name of each zone.
// The code of the globe comes after the first picture of the page. Then the page draws again.
const globe = loadGlobe(
  { box: byId("globe"), tools: byId("globe-tools"), words: byId("words"), whole: byId<HTMLButtonElement>("whole") },
  (anchor) => {
    selected = anchor;
    draw(false);
  },
  { regionNames: true },
  () => {
    draw(false);
  },
);

frames.forEach((frame, at) => {
  const button = h(
    "button",
    { type: "button", class: "step", "data-step": at, "aria-label": stepName(at, frames.length, frame.step) },
    h("span", { class: "number" }, String(at + 1)),
    // The space keeps the number and the title two words in the text of the button.
    " ",
    h("span", { class: "label" }, frame.step.title),
  );
  button.addEventListener("click", () => {
    stop();
    go(at);
  });
  rail.append(h("li", {}, button));
});

/** This function selects an incident and draws the page again. A second selection of the same incident removes the selection. The camera of the globe goes to the incident. */
function select(anchor: string): void {
  selected = selected === anchor ? undefined : anchor;
  draw(true);
}

/** This function goes to a step. It selects the incident of the new message of the step. */
function go(at: number): void {
  index = Math.max(0, Math.min(last, at));
  const frame = frames[index]!;
  const fresh = frame.reports[0]?.id;
  const holder = fresh === undefined ? undefined : frame.incidents.find((incident) => incident.reports.includes(fresh));
  if (holder !== undefined) selected = holder.anchor;
  else if (!frame.incidents.some((incident) => incident.anchor === selected)) selected = undefined;
  // A step does not move the camera, so the eye can follow a change from step to step.
  draw(false);
}

/** This function draws the frame of the step. With `move`, the camera of the globe goes to the selected incident. */
function draw(move: boolean): void {
  const frame = frames[index]!;
  const payload = maps[index]!;
  byId("clock").textContent = clock(frame.step.at);
  byId("step-title").textContent = `${stepLabel(index, frames.length)}: ${frame.step.title}`;
  byId("story").textContent = frame.step.story;
  for (const button of rail.querySelectorAll<HTMLButtonElement>("button.step")) {
    const at = Number(button.dataset["step"]);
    button.toggleAttribute("aria-current", at === index);
    button.classList.toggle("done", at < index);
  }
  back.disabled = index === 0;
  next.disabled = index === last;
  const count = counts(frames, index);
  byId("count-messages").textContent = String(count.messages);
  byId("count-reports").textContent = String(count.reports);
  byId("count-incidents").textContent = String(count.incidents);
  byId("count-levels").textContent = String(count.levels);
  // A browser with no WebGL 2 gets the flat map of the same payload.
  const onGlobe = globe.show(payload, selected, move);
  mapBox.hidden = onGlobe;
  mapBox.replaceChildren(...(onGlobe ? [] : [drawMapView(payload.view, { basemap: payload.basemap, regionNames: true, ...(selected === undefined ? {} : { selected }), select })]));
  // The legend names each status other than actual that the map shows.
  drawStatusLegend(byId("legend"), payload.view);
  byId("levels").replaceChildren(drawLevels(frame));
  byId("sources").replaceChildren(drawSources(frame));
  byId("incidents").replaceChildren(drawIncidents(frame, selected, select));
  byId("message").replaceChildren(drawMessage(frame));
}

function stop(): void {
  if (timer !== undefined) window.clearInterval(timer);
  timer = undefined;
  play.textContent = "Play";
  play.setAttribute("aria-pressed", "false");
}

back.addEventListener("click", () => {
  stop();
  go(index - 1);
});
next.addEventListener("click", () => {
  stop();
  go(index + 1);
});
play.addEventListener("click", () => {
  if (timer !== undefined) {
    stop();
    return;
  }
  if (index === last) go(0);
  play.textContent = "Pause";
  play.setAttribute("aria-pressed", "true");
  timer = window.setInterval(() => {
    if (index >= last) stop();
    else go(index + 1);
  }, 2600);
});
byId("demo").addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest("summary, pre") !== null) return;
  if (event.key === "ArrowRight") {
    stop();
    go(index + 1);
  } else if (event.key === "ArrowLeft") {
    stop();
    go(index - 1);
  }
});

// The first view is the step at index 4: two people have a level, and the flood incident has three messages.
go(4);
