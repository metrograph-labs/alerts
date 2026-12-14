/**
 * This module holds the shared parts of the pages of the links: the check-in page and the acknowledgment page. Each page is
 * one constant text on the listener of the intake. The fragment of its link gives the token and the id, and a browser does
 * not send the fragment.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostFaceFactory } from "@procedures/peer";

/** The style of each page of a link. It works on the width of a phone, in the light and dark modes. */
export const LINK_PAGE_STYLE = `
:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #14171c; --muted: #5a6270; --card: #ffffff; --line: #d5d9e0; --accent: #1f5fd1; --accent-fg: #ffffff; --good: #116b34; --bad: #a3261b; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f1215; --fg: #e8eaee; --muted: #9aa3b2; --card: #191d22; --line: #2c323a; --accent: #5b8ff0; --accent-fg: #0b0d10; --good: #5fd08a; --bad: #ff8a7d; } }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--bg); color: var(--fg); font: 17px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 24px 20px; }
h1 { margin: 0 0 16px; font-size: 1.6rem; overflow-wrap: anywhere; }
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

const hashOf = (text: string): string => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * This function gives the policy of the content of a page. Only the script and the style of the page operate, by their
 * hashes. The page connects only to its own origin, and no other page can show it in a frame.
 */
export function linkPagePolicy(script: string): string {
  return [
    "default-src 'none'",
    `script-src ${hashOf(script)}`,
    `style-src ${hashOf(LINK_PAGE_STYLE)}`,
    "connect-src 'self'",
    "img-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** This function gives the HTML text of a page: its title, the content of its `main` element and its script. */
export function linkPage(parts: { readonly title: string; readonly main: string; readonly script: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${parts.title}</title>
<style>${LINK_PAGE_STYLE}</style>
</head>
<body>
<main>
${parts.main}
</main>
<script>${parts.script}</script>
</body>
</html>
`;
}

/** This function gives the headers of each answer of a page. The browser keeps no copy, and it sends no referrer. */
export function linkPageHeaders(policy: string): Readonly<Record<string, string>> {
  return Object.freeze({
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": policy,
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
}

/**
 * This function gives the face of a page of a link. The face takes only `GET` and `HEAD` on its path. Each other request goes
 * to the next face of the listener. Each request goes through the request tracking of the host.
 */
export function linkPageFace(path: string, page: string, headers: Readonly<Record<string, string>>): HostFaceFactory {
  const bytes = Buffer.from(page, "utf8");
  return (context) => {
    const serve = (method: string | undefined, res: ServerResponse): void => {
      res.writeHead(200, { ...headers, "Content-Length": String(bytes.length) });
      res.end(method === "HEAD" ? undefined : bytes);
    };
    const handler = (req: IncomingMessage, res: ServerResponse): boolean => {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      if ((req.url ?? "/").split("?")[0] !== path) return false;
      if (context.track === undefined) serve(req.method, res);
      else
        context.track(req, res, path, () => serve(req.method, res)).catch((error: unknown) => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
            res.end("The face could not send the page.");
          } else res.destroy(error instanceof Error ? error : new Error(String(error)));
        });
      return true;
    };
    return { handler, endpoint: { type: "page", scheme: "http", path } };
  };
}
