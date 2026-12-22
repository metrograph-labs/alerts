/**
 * This module holds the check-in page (AL-68-runtime-2): one button and a field for the code, on the listener of the intake.
 *
 * - The page is one constant text. It holds no token, no check-in id and no value of the configuration.
 * - The link of the person holds the token and the check-in id in its fragment: `/checkin#token=<token>&checkin=<id>`. A
 *   browser does not send the fragment to the server. Thus no request line, no log line and no proxy gets the token.
 * - The script of the page reads the fragment. It posts `{ checkIn, code }` to the procedure `alerts.checkin` with the token.
 * - A usual tap and a duress tap show the same answer. A refusal shows one fixed text, and it tells no code.
 * - The page has no external script, style, font or image. The policy of its content permits only its own script and style.
 */
import type { HostFaceFactory } from "@procedures/peer";
import { CHECK_IN_CODE_LENGTH, CHECK_IN_PATH } from "./checkin-intake.ts";
import { linkPage, linkPageFace, linkPageHeaders, linkPagePolicy } from "./link-page.ts";
import { TELL_BASE_PATH } from "./tell-intake.ts";

/** The path of the check-in page on the listener of the intake. It is outside the base path of the procedures. */
export const CHECK_IN_PAGE_PATH = "/checkin";

/**
 * This function gives the check-in link of a check-in (AL-273): the page on the phone origin of the intake. The fragment of
 * the link holds the token and the id of the check-in. The script of the page reads the two from the fragment.
 */
export function checkInLink(origin: string, token: string, checkIn: string): string {
  return `${origin}${CHECK_IN_PAGE_PATH}#${new URLSearchParams({ token, checkin: checkIn }).toString()}`;
}

/** The name of the face of the check-in page in the procedures host. */
export const CHECK_IN_PAGE_FACE = "checkin-page";

/** The texts that the page shows. Each answer of the intake gets one of them. No text holds a code or a token. */
export const CHECK_IN_PAGE_TEXTS = {
  taken: "The check-in is received.",
  refused: "The intake did not take the check-in. Examine the link and the code.",
  unreached: "The page did not reach the intake. Try again.",
  link: "This link has no token or no check-in. Open the full link of the check-in.",
  sending: "The page sends the check-in.",
} as const;

// The procedure of the check-ins, relative to the page. Thus a proxy that serves the listener under a prefix keeps the path.
const TARGET = `${TELL_BASE_PATH.slice(1)}/${CHECK_IN_PATH.join("/")}`;

const SCRIPT = `
(() => {
  "use strict";
  const TEXTS = ${JSON.stringify(CHECK_IN_PAGE_TEXTS)};
  const form = document.getElementById("form");
  const code = document.getElementById("code");
  const button = document.getElementById("button");
  const note = document.getElementById("note");
  const say = (text, kind) => {
    note.textContent = text;
    note.dataset.kind = kind;
  };
  // A second link in the same tab changes only the fragment. The button must not send the check-in of the first link.
  addEventListener("hashchange", () => location.reload());
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get("token") || "";
  const checkIn = params.get("checkin") || "";
  if (token === "" || checkIn === "") {
    button.disabled = true;
    say(TEXTS.link, "bad");
    return;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const typed = code.value;
    code.value = "";
    button.disabled = true;
    say(TEXTS.sending, "wait");
    let shown = TEXTS.unreached;
    try {
      const response = await fetch(${JSON.stringify(TARGET)}, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify(typed === "" ? { checkIn } : { checkIn, code: typed }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
      if (response.status < 500) {
        const answer = response.ok ? await response.json() : undefined;
        shown = answer !== null && typeof answer === "object" && answer.ok === true ? TEXTS.taken : TEXTS.refused;
      }
    } catch {
      shown = TEXTS.unreached;
    }
    say(shown, shown === TEXTS.taken ? "good" : "bad");
    button.disabled = false;
  });
})();
`;

/** The policy of the content of the check-in page (`linkPagePolicy`). Only the script and the style of the page operate. */
export const CHECK_IN_PAGE_POLICY: string = linkPagePolicy(SCRIPT);

/** The check-in page: one constant HTML text with no value of the configuration. */
export const CHECK_IN_PAGE: string = linkPage({
  title: "Check in",
  main: `<h1>Check in</h1>
<form id="form" autocomplete="off">
<label for="code">Code</label>
<p class="hint" id="hint">Enter your code. If this check-in has no code, keep the field empty.</p>
<input id="code" name="code" type="password" maxlength="${String(CHECK_IN_CODE_LENGTH)}" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="text" aria-describedby="hint">
<button id="button" type="submit">Check in</button>
<p id="note" role="status" aria-live="polite"></p>
</form>`,
  script: SCRIPT,
});

/** The headers of each answer of the check-in page. The browser keeps no copy, and it sends no referrer. */
export const CHECK_IN_PAGE_HEADERS: Readonly<Record<string, string>> = linkPageHeaders(CHECK_IN_PAGE_POLICY);

/** This function gives the face of the check-in page (`linkPageFace`). The face takes only `CHECK_IN_PAGE_PATH`. */
export function checkInPageFace(): HostFaceFactory {
  return linkPageFace(CHECK_IN_PAGE_PATH, CHECK_IN_PAGE, CHECK_IN_PAGE_HEADERS);
}
