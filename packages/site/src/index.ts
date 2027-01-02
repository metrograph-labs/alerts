import { byId, copyText, h, setupTheme } from "@mark1russell7/site-pages/chrome";
import { replayOf, replayPause, replaySeek } from "@mark1russell7/visuals";
import { createScrubber } from "@mark1russell7/visuals/scrubber";
import { COVERAGE_KINDS, FETCHES, FIRST_FETCH, PEOPLE, PLACES, SOURCES, STEPS } from "./demo.ts";
import { frameMap } from "./demo-map.ts";
import { atStep, demoMoments, minuteOf, momentAt, momentSpan, momentWords } from "./demo-time.ts";
import { clock, stepName } from "./explain.ts";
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
const world = { sources: SOURCES, fetches: FETCHES, start: FIRST_FETCH, kinds: COVERAGE_KINDS };
const frames = replay(STEPS, PEOPLE, PLACES, world);
// The picture changes at each step, and at two times between the steps. The scrubber can show each time.
const moments = demoMoments(frames, PEOPLE, PLACES, world);
// The map of each moment is the payload that the map route of the runtime gives: the core makes it, and the page only draws it.
const maps = new Map(moments.map((moment) => [moment, frameMap(moment.frame)]));
const last = frames.length - 1;
/** The time of the page, to the minute, and the moment that the page shows at this time. */
let time = frames[0]!.step.at;
let moment = momentAt(moments, time);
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

/** This function goes to a step, and it moves the scrubber to the time of the step. */
function go(at: number): void {
  const { step } = frames[Math.max(0, Math.min(last, at))]!;
  scrubber.setReplay(replayPause(replaySeek(scrubber.replay(), step.at)));
  show(step.at);
}

/** This function shows the picture of a time. It selects the incident of the new message of its moment. */
function show(at: number): void {
  time = minuteOf(at);
  moment = momentAt(moments, time);
  const { frame } = moment;
  const fresh = frame.reports[0]?.id;
  const holder = fresh === undefined ? undefined : frame.incidents.find((incident) => incident.reports.includes(fresh));
  if (holder !== undefined) selected = holder.anchor;
  else if (!frame.incidents.some((incident) => incident.anchor === selected)) selected = undefined;
  // A step does not move the camera, so the eye can follow a change from step to step.
  draw(false);
}

/** This function writes the time of the page: the clock, the words of the step and the rail. Between two steps, no step is the current one. */
function drawTime(): void {
  const exact = atStep(moment, time);
  const words = momentWords(moment, time, frames.length);
  byId("clock").textContent = clock(time);
  // A screen reader says each change of the words, so the same words stay in place.
  for (const [id, text] of [["step-title", words.title], ["story", words.story]] as const) if (byId(id).textContent !== text) byId(id).textContent = text;
  for (const button of rail.querySelectorAll<HTMLButtonElement>("button.step")) {
    const at = Number(button.dataset["step"]);
    button.toggleAttribute("aria-current", exact && at === moment.step);
    button.classList.toggle("done", at < moment.step || (!exact && at === moment.step));
  }
  back.disabled = exact && moment.step === 0;
  next.disabled = moment.step === last;
}

/** This function draws the picture of the moment. With `move`, the camera of the globe goes to the selected incident. */
function draw(move: boolean): void {
  const { frame } = moment;
  const payload = maps.get(moment)!;
  drawTime();
  const count = counts(moment.frames, moment.frames.length - 1);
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

// The scrubber sets each time from the first step to the last step. Its arrow keys go from one change to the next change.
// The large parts of the page change only at a moment. Between two moments, only the words of the time change.
const span = momentSpan(moments);
const scrubber = createScrubber(byId("time-box"), {
  label: "Time of the replay",
  replay: replayOf(span),
  times: moments.map((one) => one.at),
  labels: [span.from, span.to].map((at) => ({ at, text: clock(at) })),
  format: (at) => clock(minuteOf(at)),
  words: { play: "Play the time", pause: "Pause the time" },
  onChange: (state) => {
    stop();
    const at = minuteOf(state.at);
    if (momentAt(moments, at) !== moment) show(at);
    else if (at !== time) {
      time = at;
      drawTime();
    }
  },
});

/** This function goes to the step before the time of the page. Between two steps, it goes to the start of the last step. */
function goBack(): void {
  stop();
  go(atStep(moment, time) ? moment.step - 1 : moment.step);
}

/** This function goes to the step after the time of the page. */
function goNext(): void {
  stop();
  go(moment.step + 1);
}

back.addEventListener("click", goBack);
next.addEventListener("click", goNext);
play.addEventListener("click", () => {
  if (timer !== undefined) {
    stop();
    return;
  }
  if (moment.step === last) go(0);
  // One play runs at a time: the steps start from the time of the scrubber, and the scrubber stops.
  else scrubber.setReplay(replayPause(scrubber.replay()));
  play.textContent = "Pause";
  play.setAttribute("aria-pressed", "true");
  timer = window.setInterval(() => {
    if (moment.step >= last) stop();
    else go(moment.step + 1);
  }, 2600);
});
byId("demo").addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  // The slider of the scrubber has its own arrow keys.
  if (target.closest("summary, pre, input") !== null) return;
  if (event.key === "ArrowRight") goNext();
  else if (event.key === "ArrowLeft") goBack();
});

// The first view is the step at index 4: two people have a level, and the flood incident has three messages.
go(4);
