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
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostFaceFactory } from "@procedures/peer";
import { CHECK_IN_CODE_LENGTH, CHECK_IN_PATH } from "./checkin-intake.ts";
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

const STYLE = `
:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #14171c; --muted: #5a6270; --card: #ffffff; --line: #d5d9e0; --accent: #1f5fd1; --accent-fg: #ffffff; --good: #116b34; --bad: #a3261b; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f1215; --fg: #e8eaee; --muted: #9aa3b2; --card: #191d22; --line: #2c323a; --accent: #5b8ff0; --accent-fg: #0b0d10; --good: #5fd08a; --bad: #ff8a7d; } }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--bg); color: var(--fg); font: 17px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px 20px; }
h1 { margin: 0 0 16px; font-size: 1.6rem; }
label { display: block; font-weight: 600; margin-bottom: 6px; }
p.hint { margin: 0 0 8px; color: var(--muted); font-size: 0.95rem; }
input { width: 100%; font: inherit; font-size: 1.2rem; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); color: var(--fg); }
button { width: 100%; margin-top: 20px; min-height: 64px; font: inherit; font-size: 1.35rem; font-weight: 700; border: 0; border-radius: 14px; background: var(--accent); color: var(--accent-fg); cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
input:focus-visible, button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
#note { min-height: 1.5em; margin: 16px 0 0; font-weight: 600; }
#note[data-kind="good"] { color: var(--good); }
#note[data-kind="bad"] { color: var(--bad); }
#note[data-kind="wait"] { color: var(--muted); }
`;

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

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * The policy of the content of the check-in page. Only the script and the style of the page operate, by their hashes. The
 * page connects only to its own origin, and no other page can show it in a frame.
 */
export const CHECK_IN_PAGE_POLICY: string = [
  "default-src 'none'",
  `script-src ${hashOf(SCRIPT)}`,
  `style-src ${hashOf(STYLE)}`,
  "connect-src 'self'",
  "img-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** The check-in page: one constant HTML text with no value of the configuration. */
export const CHECK_IN_PAGE: string = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Check in</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Check in</h1>
<form id="form" autocomplete="off">
<label for="code">Code</label>
<p class="hint" id="hint">Enter your code. If this check-in has no code, keep the field empty.</p>
<input id="code" name="code" type="password" maxlength="${String(CHECK_IN_CODE_LENGTH)}" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="text" aria-describedby="hint">
<button id="button" type="submit">Check in</button>
<p id="note" role="status" aria-live="polite"></p>
</form>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

/** The headers of each answer of the check-in page. The browser keeps no copy, and it sends no referrer. */
export const CHECK_IN_PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": CHECK_IN_PAGE_POLICY,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
});

const PAGE_BYTES = Buffer.from(CHECK_IN_PAGE, "utf8");

/**
 * This function gives the face of the check-in page. The face takes only `GET` and `HEAD` on `CHECK_IN_PAGE_PATH`. Each other
 * request goes to the next face of the listener. Each request goes through the request tracking of the host.
 */
export function checkInPageFace(): HostFaceFactory {
  return (context) => {
    const serve = (method: string | undefined, res: ServerResponse): void => {
      res.writeHead(200, { ...CHECK_IN_PAGE_HEADERS, "Content-Length": String(PAGE_BYTES.length) });
      res.end(method === "HEAD" ? undefined : PAGE_BYTES);
    };
    const handler = (req: IncomingMessage, res: ServerResponse): boolean => {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      if ((req.url ?? "/").split("?")[0] !== CHECK_IN_PAGE_PATH) return false;
      if (context.track === undefined) serve(req.method, res);
      else
        context.track(req, res, CHECK_IN_PAGE_PATH, () => serve(req.method, res)).catch((error: unknown) => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
            res.end("The face could not send the page.");
          } else res.destroy(error instanceof Error ? error : new Error(String(error)));
        });
      return true;
    };
    return { handler, endpoint: { type: "page", scheme: "http", path: CHECK_IN_PAGE_PATH } };
  };
}
