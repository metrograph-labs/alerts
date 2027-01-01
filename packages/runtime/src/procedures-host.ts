/**
 * This module holds the one procedures host of the runtime (AL-95, direction 40). One host serves three parts, with one
 * check of the tokens. The parts are the exchange of the copies (`exchange-http.ts`), the intake of the operator
 * (`tell-intake.ts`) and the API with the local page (`api.ts`, AL-212).
 *
 * - The host has a listener for each part. The exchange is on the address `listen` of `copy.json`. The intake and the API
 *   are on the loopback address, each on its port.
 * - Each listener has one face of procedures, with its base path, its procedures and its rules. The listener of the API also
 *   has the face of the page.
 * - The API needs no token, as before: only this computer reaches the loopback address. Its face takes only the paths of
 *   its routes (`isApiRequest`), and the face of the page gets each other request.
 * - Each token is good only on the listener of its part. The token of the exchange gets no call of the intake, and the
 *   token of the intake gets no call of the exchange. The message of a refusal holds no token.
 * - The face of the exchange changes nothing (`effects.writes` is empty), as the host of the exchange before.
 * - The base paths and the tokens did not change. Thus the other copies and the clients of the intake need no change.
 * - The listener of the intake also takes the procedure `alerts.report` (AL-242) with a token of its own. Each token gets only its own procedures.
 * - With check-ins, the listener of the intake also takes the procedure `alerts.checkin` (AL-68) with the token of the intake.
 * - The token of the check-in links (AL-273) gets only the procedure `alerts.checkin`.
 * - With acknowledgment links, the listener also takes the procedure `alerts.ack`. The token of these links gets only that procedure.
 * - With drills, the listener also takes the procedure `alerts.drill.start`. Only the token of the operator gets it.
 * - With an interest graph, the listener also takes the procedure `alerts.interest.answer`. Only the token of the operator gets it.
 * - The face of the intake permits the phone origin of the links in its browser checks. A proxy takes that origin to the listener.
 */
import { timingSafeEqual } from "node:crypto";
import { createRegistry, hostPolicy, methodToPath, ms, type Credentials, type Method, type RequestIdentity } from "@procedures/client";
import { createProcedureHost, httpFace, LOCAL_LISTENER_KNOBS, staticFace, type HostListener, type ProcedureHost, type ProcedureHostFaces } from "@procedures/peer";
import type { CopyListen } from "@mark1russell7/alerts";
import { ACK_KEY, ackProcedures, type AckIntake } from "./ack-intake.ts";
import { ACK_PAGE_FACE, ackPageFace } from "./ack-page.ts";
import { apiProcedures, isApiRequest, LOOPBACK, PAGE_HEADERS, PAGE_INDEX, type ApiOptions } from "./api.ts";
import type { ConfigFiles } from "./config-sync.ts";
import { EXCHANGE_LIMIT } from "./copy.ts";
import { DRILL_START_KEY, drillProcedures, type DrillIntake } from "./drill-intake.ts";
import { DRILL_RUNS_KEY, drillLedgerProcedures, type DrillLedgerReader } from "./drill-ledger-call.ts";
import { gapLedgerProcedures, UPTIME_GAPS_KEY, type GapLedgerReader } from "./gap-ledger-call.ts";
import { NEWS_WEEK_KEY, newsWeekProcedures, type NewsWeekReader } from "./news-week-call.ts";
import { PLACEMENT_ASK_KEY, placementAskProcedures, type PlacementAskReader } from "./placement-ask-call.ts";
import { CONFIG_FILES_KEY, ENTRIES_KEY, EXCHANGE_BASE_PATH, EXCHANGE_TOKEN_LENGTH, entriesProcedures } from "./exchange-http.ts";
import type { EntriesSource } from "./peers.ts";
import { CHECK_IN_KEY, checkInProcedures, type CheckInIntake } from "./checkin-intake.ts";
import { CHECK_IN_PAGE_FACE, checkInPageFace } from "./checkin-page.ts";
import { basicPrincipal, POSITION_KEY, type PositionIntake } from "./position-intake.ts";
import { REPORT_KEY, reportProcedures, type ReportIntake } from "./report-intake.ts";
import { TELL_BASE_PATH, TELL_CALL_LIMIT, TELL_KEY, TELL_TOKEN_LENGTH, tellProcedures, type TellIntake } from "./tell-intake.ts";
import { INTEREST_ANSWER_KEY, touchProcedures, type TouchIntake } from "./touch-intake.ts";

/** The name of the host. Its listeners are the parts `procedures.listen.exchange`, `procedures.listen.tell` and `procedures.listen.api` of the service. */
export const PROCEDURES_HOST = "procedures";

/** The part of the exchange of the host. */
export interface ExchangePart {
  /** The parts of the runtime that serve the procedure `alerts.log.entries`. */
  readonly source: EntriesSource;
  /** The token of the exchange, the key `COPY_TOKEN` of `secrets.env`. Each copy has the same token. */
  readonly token: string;
  /** The address and the port of the listener: the field `listen` of `copy.json`. The function `parseCopySettings` of the core checks it. */
  readonly listen: CopyListen;
  /** The answer of the procedure `alerts.config.files`. Without it, the host does not serve the procedure. */
  readonly configFiles?: ConfigFiles;
}

/** The part of the intake of the operator of the host. */
export interface TellPart {
  readonly intake: TellIntake;
  /** The token of the intake: the text of the file `tell.token`. */
  readonly token: string;
  /** The port on the loopback address: the field `port` of the entry `tell`. The port 0 takes a free port. */
  readonly port: number;
  /** The intake of the fixes of the moving places (AL-40). With it, the face of the intake also takes the procedure `alerts.position`. */
  readonly position?: PositionIntake;
  /** The intake of the reports of local producers (AL-242). With it, the face of the intake also takes the procedure `alerts.report`. */
  readonly report?: ReportPart;
  /**
   * The intake of the check-ins (AL-68). With it, the face of the intake also takes the procedure `alerts.checkin`. The
   * listener of the intake also serves the check-in page at `CHECK_IN_PAGE_PATH` (AL-68-runtime-2).
   */
  readonly checkIn?: CheckInIntake;
  /**
   * The token of the check-in links (AL-273): the text of the file `checkin.token`. It gets only the procedure
   * `alerts.checkin`. Thus a link in a push holds no token of the operator.
   */
  readonly checkInToken?: string;
  /**
   * The intake of the acknowledgment links. With it, the face of the intake also takes the procedure `alerts.ack`. The
   * listener of the intake also serves the acknowledgment page at `ACK_PAGE_PATH`.
   */
  readonly ack?: AckIntake;
  /** The token of the acknowledgment links: the text of the file `ack.token`. It gets only the procedure `alerts.ack`. */
  readonly ackToken?: string;
  /**
   * The intake of the starts of a drill on demand. With it, the face of the intake also takes the procedure
   * `alerts.drill.start`. Only `token` gets it: no token of a link or of a producer starts a drill.
   */
  readonly drill?: DrillIntake;
  /** The reader of the ledger of the drills. With it, the face of the intake also takes the procedure `alerts.drill.runs`. Only `token` gets it. */
  readonly drillRuns?: DrillLedgerReader;
  /** The intake of the answers on incidents. With it, the face of the intake also takes the procedure `alerts.interest.answer`. Only `token` gets it. */
  readonly touch?: TouchIntake;
  /** The reader of the ledger of the gaps. With it, the face of the intake also takes the procedure `alerts.uptime.gaps`. Only `token` gets it. */
  readonly gaps?: GapLedgerReader;
  /** The reader of the record of the news reader. With it, the face of the intake also takes the procedure `alerts.news.week`. Only `token` gets it. */
  readonly newsWeek?: NewsWeekReader;
  /** The reader of the ask for the next copy. With it, the face of the intake also takes the procedure `alerts.placement.ask`. Only `token` gets it. */
  readonly placementAsk?: PlacementAskReader;
  /**
   * The phone origin of the intake (AL-273): the field `phoneIntake` of `copy.json`. The page of a link posts from
   * this origin through a proxy. Thus the face of the intake permits this origin and its host name in the browser checks.
   */
  readonly phoneOrigin?: string;
}

/** The part of the reports of local producers: the procedure `alerts.report` on the listener of the intake (AL-242). */
export interface ReportPart {
  readonly intake: ReportIntake;
  /** The token of the procedure: the text of the file `report.token`. It is not the token of the intake of the operator. */
  readonly token: string;
}

/** The options of `runtimeHost`. The host has one part or more. The service of the runtime always gives the part `api`. */
export interface RuntimeHostOptions {
  readonly exchange?: ExchangePart;
  readonly tell?: TellPart;
  /** The API and the local page on the loopback address, on the port `port` of the options (AL-212). */
  readonly api?: ApiOptions;
}

// One token of a face: the principal of its calls and the names of the procedures that it gets.
interface FaceToken {
  readonly token: string;
  readonly principal: string;
  readonly keys: readonly string[];
}

// One face of the host: its listener, its base path, its tokens and its rules.
interface Face {
  readonly name: "exchange" | "tell" | "api";
  readonly basePath: string;
  // The face of the API has no token: only this computer reaches its listener.
  readonly tokens: readonly FaceToken[] | undefined;
  readonly listener: HostListener;
  readonly expose: readonly string[];
  readonly readOnly: boolean;
  // The phone app of the intake sends the token as the password of HTTP Basic auth (AL-40).
  readonly basic: boolean;
  // The browser origins that the face permits, with their host names (AL-273). A proxy can keep the host or set the loopback host.
  readonly origins?: readonly string[];
}

/**
 * This function gives the one procedures host of the runtime. It starts nothing: the service of the process declares its
 * parts (`host.declare(svc)`). Each call needs the token of the listener that takes it.
 *
 * @throws Error when the options have no part, or when a token is shorter than its least length. The message holds no token.
 */
export function runtimeHost(options: RuntimeHostOptions): ProcedureHost {
  const { exchange, tell, api } = options;
  if (exchange === undefined && tell === undefined && api === undefined) throw new Error("The procedures host needs the part exchange, the part tell or the part api.");
  if (exchange !== undefined && exchange.token.length < EXCHANGE_TOKEN_LENGTH) throw new Error(`The token of the exchange has fewer than ${EXCHANGE_TOKEN_LENGTH} characters.`);
  if (tell !== undefined && tell.token.length < TELL_TOKEN_LENGTH) throw new Error(`The token of the intake has fewer than ${TELL_TOKEN_LENGTH} characters.`);
  const routes = api === undefined ? [] : apiProcedures(api);
  const report = tell?.report;
  if (report !== undefined && report.token.length < TELL_TOKEN_LENGTH) throw new Error(`The token of the reports has fewer than ${TELL_TOKEN_LENGTH} characters.`);
  if (report !== undefined && report.token === tell?.token) throw new Error("The token of the reports is the token of the intake. Each one needs its own token file.");
  const linkToken = tell?.checkIn === undefined ? undefined : tell.checkInToken;
  if (linkToken !== undefined && linkToken.length < TELL_TOKEN_LENGTH) throw new Error(`The token of the check-in links has fewer than ${TELL_TOKEN_LENGTH} characters.`);
  if (linkToken !== undefined && (linkToken === tell?.token || linkToken === report?.token)) throw new Error("The token of the check-in links is the token of another part. Each one needs its own token file.");
  const ackToken = tell?.ack === undefined ? undefined : tell.ackToken;
  if (ackToken !== undefined && ackToken.length < TELL_TOKEN_LENGTH) throw new Error(`The token of the acknowledgment links has fewer than ${TELL_TOKEN_LENGTH} characters.`);
  if (ackToken !== undefined && (ackToken === tell?.token || ackToken === report?.token || ackToken === linkToken)) throw new Error("The token of the acknowledgment links is the token of another part. Each one needs its own token file.");
  // The pages of the links come first on their listener. Each one takes only its own path, and the face of the intake gets each other request.
  const linkPages = [...(tell?.checkIn === undefined ? [] : [CHECK_IN_PAGE_FACE]), ...(tell?.ack === undefined ? [] : [ACK_PAGE_FACE])];
  const tellKeys = [TELL_KEY, ...(tell?.position === undefined ? [] : [POSITION_KEY]), ...(tell?.checkIn === undefined ? [] : [CHECK_IN_KEY]), ...(tell?.ack === undefined ? [] : [ACK_KEY]), ...(tell?.drill === undefined ? [] : [DRILL_START_KEY]), ...(tell?.drillRuns === undefined ? [] : [DRILL_RUNS_KEY]), ...(tell?.touch === undefined ? [] : [INTEREST_ANSWER_KEY]), ...(tell?.gaps === undefined ? [] : [UPTIME_GAPS_KEY]), ...(tell?.newsWeek === undefined ? [] : [NEWS_WEEK_KEY]), ...(tell?.placementAsk === undefined ? [] : [PLACEMENT_ASK_KEY])];
  const exchangeKeys = exchange?.configFiles === undefined ? [ENTRIES_KEY] : [ENTRIES_KEY, CONFIG_FILES_KEY];
  const faces: Face[] = [
    ...(exchange === undefined
      ? []
      : [
          {
            name: "exchange" as const,
            basePath: EXCHANGE_BASE_PATH,
            tokens: [{ token: exchange.token, principal: "copy", keys: exchangeKeys }],
            listener: { name: "exchange", host: exchange.listen.host, port: exchange.listen.port, faces: ["exchange"], knobs: LOCAL_LISTENER_KNOBS },
            expose: exchangeKeys,
            readOnly: true,
            basic: false,
          },
        ]),
    ...(tell === undefined
      ? []
      : [
          {
            name: "tell" as const,
            basePath: TELL_BASE_PATH,
            tokens: [
              { token: tell.token, principal: "operator", keys: tellKeys },
              ...(report === undefined ? [] : [{ token: report.token, principal: "producer", keys: [REPORT_KEY] }]),
              ...(linkToken === undefined ? [] : [{ token: linkToken, principal: "person", keys: [CHECK_IN_KEY] }]),
              ...(ackToken === undefined ? [] : [{ token: ackToken, principal: "person", keys: [ACK_KEY] }]),
            ],
            listener: { name: "tell", host: "127.0.0.1", port: tell.port, faces: [...linkPages, "tell"], knobs: LOCAL_LISTENER_KNOBS },
            expose: report === undefined ? tellKeys : [...tellKeys, REPORT_KEY],
            readOnly: false,
            basic: true,
            ...(linkPages.length === 0 || tell.phoneOrigin === undefined ? {} : { origins: [new URL(tell.phoneOrigin).origin] }),
          },
        ]),
    ...(api === undefined
      ? []
      : [
          {
            name: "api" as const,
            basePath: "/",
            tokens: undefined,
            listener: { name: "api", host: LOOPBACK, port: api.port, faces: api.page === undefined ? ["api"] : ["api", "page"], knobs: LOCAL_LISTENER_KNOBS },
            expose: routes.map((procedure) => procedure.path.join(".")),
            readOnly: true,
            basic: false,
          },
        ]),
  ];
  const procedures = [
    ...(exchange === undefined ? [] : entriesProcedures(exchange.source, exchange.configFiles)),
    ...(tell === undefined ? [] : tellProcedures(tell.intake, tell.position)),
    ...(tell?.checkIn === undefined ? [] : checkInProcedures(tell.checkIn)),
    ...(tell?.ack === undefined ? [] : ackProcedures(tell.ack)),
    ...(tell?.drill === undefined ? [] : drillProcedures(tell.drill)),
    ...(tell?.drillRuns === undefined ? [] : drillLedgerProcedures(tell.drillRuns)),
    ...(tell?.touch === undefined ? [] : touchProcedures(tell.touch)),
    ...(tell?.gaps === undefined ? [] : gapLedgerProcedures(tell.gaps)),
    ...(tell?.newsWeek === undefined ? [] : newsWeekProcedures(tell.newsWeek)),
    ...(tell?.placementAsk === undefined ? [] : placementAskProcedures(tell.placementAsk)),
    ...(report === undefined ? [] : reportProcedures(report.intake)),
    ...routes,
  ];
  // The check of the tokens reads the endpoints of the host at each request. A listener has its port only after its start.
  let host: ProcedureHost | undefined;
  const faceOf = (credentials: Credentials): Face | undefined => faceOfRequest(faces, host?.info.endpoints() ?? [], credentials);
  const facesOption: ProcedureHostFaces = Object.fromEntries([
    // A face with a name that is not `http` needs its factory. Each face is an HTTP face on the listener of its part.
    ...faces.map((face) => [
      face.name,
      httpFace({
        basePath: face.basePath,
        expose: [...face.expose],
        ...(face.readOnly ? { narrowing: { effects: { writes: [] } } } : {}),
        // A browser reads the routes of the API with GET. The face takes only these paths, and the page gets each other path.
        ...(face.name === "api" ? { allowGet: true, match: isApiRequest } : {}),
        ...(face.origins === undefined ? {} : { allowedOrigins: [...face.origins], allowedHosts: face.origins.map((origin) => new URL(origin).hostname) }),
      }),
    ]),
    // The face of the page comes after the face of the API on its listener. A path of no file gets 404, as before.
    ...(api?.page === undefined ? [] : [["page", staticFace({ root: api.page, index: PAGE_INDEX, fallback: false, headers: PAGE_HEADERS })]]),
    ...(tell?.checkIn === undefined ? [] : [[CHECK_IN_PAGE_FACE, checkInPageFace()]]),
    ...(tell?.ack === undefined ? [] : [[ACK_PAGE_FACE, ackPageFace()]]),
  ]);
  host = createProcedureHost({
    name: PROCEDURES_HOST,
    registry: createRegistry({ name: "alerts-procedures", procedures }),
    policy: hostPolicy({
      principalOf: (credentials, request) => identityOf(faceOf(credentials), credentials, request.method),
      // A caller with the token of its listener is a part of the system: it can set the baggage of the traces.
      trustBaggage: (request) => request.principal?.via === "token",
      strictCalls: true,
      expose: faces.flatMap((face) => face.expose),
      // The reader of the exchange stops its call at EXCHANGE_LIMIT. Thus the larger limit of the host does not hold it longer.
      timeout: ms(Math.max(EXCHANGE_LIMIT, TELL_CALL_LIMIT)),
    }),
    faces: facesOption,
    listen: faces.map((face) => face.listener),
    // The probes of the service are on the probe port of the loopback. The listeners of the host give no probe.
    probes: false,
  });
  return host;
}

/**
 * This function gives the face of the listener that took a request. It reads the local port and the local address of
 * the socket, and the endpoints of the host. With no match, or with two matches, it gives undefined. Then the request is refused.
 */
export function faceOfRequest<F extends { readonly basePath: string }>(faces: readonly F[], endpoints: readonly { readonly type: string; readonly address: string }[], credentials: Credentials): F | undefined {
  const port = credentials.connection?.localPort;
  if (port === undefined) return undefined;
  // An endpoint address is `http://<host>:<port><base path>`. An IPv6 host has no brackets, thus the port is after the last colon.
  const served = endpoints.flatMap((endpoint) => {
    const match = endpoint.type === "http" ? /^http:\/\/(.+):(\d+)(\/[^:]*)$/u.exec(endpoint.address) : null;
    return match === null ? [] : [{ host: match[1]!, port: Number(match[2]), path: match[3]! }];
  });
  const onPort = served.filter((item) => item.port === port);
  const local = credentials.connection?.localAddress?.replace(/^::ffff:/u, "");
  const picked = onPort.length === 1 ? onPort : onPort.filter((item) => item.host === local);
  if (picked.length !== 1) return undefined;
  return faces.find((face) => face.basePath === picked[0]!.path);
}

// The identity of a request with a token of its face, or undefined, which refuses the request. A token gets only its own procedures.
function identityOf(face: Face | undefined, credentials: Credentials, method: Method): RequestIdentity | undefined {
  if (face === undefined) return undefined;
  // The API has no token. Its listener is on the loopback address, and its face changes nothing.
  if (face.tokens === undefined) return { principal: { id: "loopback", via: "loopback" } };
  const sent = face.basic ? (basicPrincipal(credentials).bearer ?? credentials.bearer) : credentials.bearer;
  if (sent === undefined) return undefined;
  const matched = face.tokens.find((item) => sameToken(sent, item.token));
  if (matched === undefined || !matched.keys.includes(methodToPath(method).join("."))) return undefined;
  return { principal: { id: matched.principal, via: "token" } };
}

// The comparison of two tokens in a time that does not depend on the first different character.
function sameToken(sent: string, token: string): boolean {
  const a = Buffer.from(sent, "utf8");
  const b = Buffer.from(token, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
