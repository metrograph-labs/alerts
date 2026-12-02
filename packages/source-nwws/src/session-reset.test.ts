import { createServer, type Server, type Socket } from "node:net";
import { wallClock } from "@mark1russell7/algebra/clock";
import { afterEach, describe, expect, it } from "vitest";
import { openXmppSession, type EndKind, type Session } from "./session.ts";

// These tests reset the TCP link at each early step of the login (AL-291). A reset must end the session with the kind
// network, and must not give an unhandled rejection: in the runtime, an unhandled rejection stops the process.
const DOMAIN = "nwws.example.org";

/** The step of the login at which the server resets the link. */
type ResetAt = "accept" | "first bytes";

const servers: Server[] = [];
const sessions: Session[] = [];
const rejections: unknown[] = [];
const onRejection = (reason: unknown): void => {
  rejections.push(reason);
};
process.on("unhandledRejection", onRejection);

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
  rejections.length = 0;
});

/** This function starts a TCP server that resets each connection at the step. */
async function resetServer(at: ResetAt): Promise<string> {
  const reset = (socket: Socket): void => {
    socket.resetAndDestroy();
  };
  const server = createServer((socket) => {
    if (at === "accept") reset(socket);
    else socket.once("data", () => reset(socket));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the server has no port");
  return `xmpp://127.0.0.1:${String(address.port)}`;
}

/** This function opens one session to the service, and gives the end of the session. */
function endOf(service: string): Promise<{ readonly reason: string; readonly kind: EndKind }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the session did not end in 5 s")), 5_000);
    const session = openXmppSession(
      {
        service,
        domain: DOMAIN,
        room: `nwws@conference.${DOMAIN}`,
        username: "reader",
        password: "secret-7c2a91",
        nickname: "alerts-0000000b",
        history: { maxStanzas: 10 },
        keepalive: 60_000,
        timeout: 4_000,
        clock: wallClock({ unref: true }),
      },
      {
        joined: () => undefined,
        product: () => undefined,
        ended: (reason, kind) => {
          clearTimeout(timer);
          resolve({ reason, kind });
        },
      },
    );
    sessions.push(session);
  });
}

/** This function waits for the next turns of the event loop, where a rejection with no handler shows. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));

describe("a reset of the link during the login (AL-291)", () => {
  for (const at of ["accept", "first bytes"] as const) {
    it(`ends the session with the kind network and gives no unhandled rejection, for a reset at ${at}`, async () => {
      const ended = await endOf(await resetServer(at));
      await settle();
      expect(ended.kind).toBe("network");
      expect(ended.reason).not.toContain("secret-7c2a91");
      expect(rejections).toEqual([]);
    });
  }
});
