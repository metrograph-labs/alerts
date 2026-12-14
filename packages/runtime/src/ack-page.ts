/**
 * This module holds the acknowledgment page: the headline of a message and one large button, on the listener of the intake.
 *
 * - The page is one constant text. It holds no token, no key and no value of the configuration.
 * - The link of a message holds the token, the delivery key and the headline in its fragment. A browser does not send the
 *   fragment to the server. Thus no request line, no log line and no proxy gets the token.
 * - An open of the page changes nothing and sends nothing. Only a push of the button posts `{ key }` to the procedure
 *   `alerts.ack` with the token. Thus a preview of the link by an app acknowledges nothing.
 * - The page shows the headline as text, not as HTML.
 * - A second link in the same tab changes only the fragment. The page then loads again, thus its button is for the new message.
 * - The page has no external script, style, font or image. The policy of its content permits only its own script and style.
 */
import { truncate } from "@mark1russell7/text/length";
import type { HostFaceFactory } from "@procedures/peer";
import { ACK_PATH } from "./ack-intake.ts";
import { linkPage, linkPageFace, linkPageHeaders, linkPagePolicy } from "./link-page.ts";
import { TELL_BASE_PATH } from "./tell-intake.ts";

/** The path of the acknowledgment page on the listener of the intake. It is outside the base path of the procedures. */
export const ACK_PAGE_PATH = "/ack";

/** The longest acknowledgment link in characters: the limit of the URL of a Pushover message. The cut of the headline keeps it. */
export const ACK_LINK_LENGTH = 512;

/**
 * This function gives the acknowledgment link of a message: the page on the phone origin of the intake. The fragment has the
 * token, the delivery key and the headline. A headline that makes the link too long gets a cut, or it goes away.
 */
export function ackLink(origin: string, token: string, key: string, headline: string): string {
  const linkOf = (title: string): string => `${origin}${ACK_PAGE_PATH}#${new URLSearchParams({ token, key, ...(title === "" ? {} : { title }) }).toString()}`;
  // The URL code of a character can be longer than the character, thus the function measures the full link.
  for (let room = Math.min(headline.length, ACK_LINK_LENGTH); room > 0; room -= 1) {
    const link = linkOf(truncate(headline, room));
    if (link.length <= ACK_LINK_LENGTH) return link;
  }
  return linkOf("");
}

/** The name of the face of the acknowledgment page in the procedures host. */
export const ACK_PAGE_FACE = "ack-page";

/** The texts that the page shows. Each answer of the intake gets one of them. No text holds a key or a token. */
export const ACK_PAGE_TEXTS = {
  ready: "Push the button to stop the repeats of this message.",
  sending: "The page sends the acknowledgment.",
  taken: "The acknowledgment is received. The repeats of this message stop.",
  refused: "The system did not take the acknowledgment. Open the link of the newest message.",
  ended: "This message ended before. It repeats no more. If a newer message repeats, push the button of that message.",
  unreached: "The page did not reach the system. The message is not acknowledged. Try again.",
  link: "This link has no token or no message. Open the full link of the message.",
} as const;

// The procedure of the acknowledgments, relative to the page. Thus a proxy that serves the listener under a prefix keeps the path.
const TARGET = `${TELL_BASE_PATH.slice(1)}/${ACK_PATH.join("/")}`;

const SCRIPT = `
(() => {
  "use strict";
  const TEXTS = ${JSON.stringify(ACK_PAGE_TEXTS)};
  const form = document.getElementById("form");
  const headline = document.getElementById("headline");
  const button = document.getElementById("button");
  const note = document.getElementById("note");
  const say = (text, kind) => {
    note.textContent = text;
    note.dataset.kind = kind;
  };
  // A second link in the same tab changes only the fragment. The button must not acknowledge the message of the first link.
  addEventListener("hashchange", () => location.reload());
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get("token") || "";
  const key = params.get("key") || "";
  const title = params.get("title") || "";
  if (token === "" || key === "") {
    button.disabled = true;
    say(TEXTS.link, "bad");
    return;
  }
  if (title !== "") headline.textContent = title;
  say(TEXTS.ready, "wait");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    say(TEXTS.sending, "wait");
    let shown = TEXTS.unreached;
    try {
      const response = await fetch(${JSON.stringify(TARGET)}, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify({ key }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
      if (response.status < 500) {
        const answer = response.ok ? await response.json() : undefined;
        const known = answer !== null && typeof answer === "object";
        shown = known && answer.ok === true ? TEXTS.taken : known && answer.reason === "ended" ? TEXTS.ended : TEXTS.refused;
      }
    } catch {
      shown = TEXTS.unreached;
    }
    say(shown, shown === TEXTS.taken ? "good" : "bad");
    button.disabled = shown === TEXTS.taken || shown === TEXTS.ended;
  });
})();
`;

/** The policy of the content of the acknowledgment page (`linkPagePolicy`). Only the script and the style of the page operate. */
export const ACK_PAGE_POLICY: string = linkPagePolicy(SCRIPT);

/** The acknowledgment page: one constant HTML text with no value of the configuration. */
export const ACK_PAGE: string = linkPage({
  title: "Acknowledge",
  main: `<h1 id="headline">Acknowledge the message</h1>
<form id="form" autocomplete="off">
<button id="button" type="submit">Acknowledge</button>
<p id="note" role="status" aria-live="polite"></p>
</form>`,
  script: SCRIPT,
});

/** The headers of each answer of the acknowledgment page. The browser keeps no copy, and it sends no referrer. */
export const ACK_PAGE_HEADERS: Readonly<Record<string, string>> = linkPageHeaders(ACK_PAGE_POLICY);

/** This function gives the face of the acknowledgment page (`linkPageFace`). The face takes only `ACK_PAGE_PATH`. */
export function ackPageFace(): HostFaceFactory {
  return linkPageFace(ACK_PAGE_PATH, ACK_PAGE, ACK_PAGE_HEADERS);
}
