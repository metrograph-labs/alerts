/**
 * The email channel of the alert system. It sends each message as one plain-text email to the address of the person. The
 * message builder and the send come from `@procedures/notify/email`, and the transport is a parameter, for example the
 * `smtpTransport` of `@procedures/notify/email-smtp`. The channel gives the procedures of the channel contract of
 * `@mark1russell7/alerts`: `describe`, `send`, `status` and `cancel`.
 *
 * - An email goes only to an address on the opt-in list (`email-consent/1`). Each other send fails with the kind `consent`,
 *   and the mail server gets no message.
 * - The local part of the `Message-ID` is the delivery key of the message. Two copies of the system send one key with one
 *   `Message-ID`. Thus a mail client that drops a repeated `Message-ID` shows one email.
 * - An email has no sound, no repeats and no acknowledgment. Thus the channel has no silent mode.
 */

import type { ChannelDescriptor, ChannelId, ChannelProcedures, Instant, Message, SendOutcome, AddressField } from "@mark1russell7/alerts";
import { WHY_LIMITS } from "@mark1russell7/alerts";
import { sendEmail, type EmailAddress, type EmailFailure, type EmailMessage, type EmailTransport } from "@procedures/notify/email";

export { emailFailure } from "@procedures/notify/email";
export type { EmailAddress, EmailRaw, EmailTransport } from "@procedures/notify/email";
export { smtpTransport, type SmtpConnection } from "@procedures/notify/email-smtp";

/** The id of the channel. */
export const EMAIL_CHANNEL = "email" as ChannelId;

/** The time limit of one send when the options give none, in milliseconds. */
export const EMAIL_SEND_TIMEOUT_MS = 30_000;

/** The most characters of the subject and of the body of one email. The subject limit is the limit of the builder of notify. */
export const EMAIL_LIMITS = { title: 300, body: 10_000 } as const;

/** The provider id of the channel in `dependsOn` when the options give none. */
export const EMAIL_PROVIDER = "provider:email";

/**
 * The form of an email address: a local part, one `@`, and a domain with a dot. It has no white space, no angle brackets
 * and no quotes. The pattern has no nested repeats, because the load of the configuration examines each address with
 * it. The builder of notify examines the full form at each send.
 */
export const EMAIL_ADDRESS_PATTERN: string = String.raw`[^\s@<>()\[\]\\,;:"]+@[^\s@<>()\[\]\\,;:"]+\.[^\s@<>()\[\]\\,;:".]+`;

/** The fields of the address of a person on the channel: only the email address, which needs a record of the opt-in list. */
export const EMAIL_ADDRESS: readonly AddressField[] = [{ name: "address", required: true, pattern: EMAIL_ADDRESS_PATTERN, form: "an email address", optIn: true }];

/**
 * The extra headers of each email. `Auto-Submitted` (RFC 3834) tells the mail server of the person that a program sent
 * the email. Thus an automatic reply, for example an out-of-office reply, does not come back.
 */
export const EMAIL_HEADERS: Readonly<Record<string, string>> = { "Auto-Submitted": "auto-generated" };

/** The options of the email channel. */
export interface EmailChannelOptions {
  /** The transport of each email, for example the `smtpTransport` of `@procedures/notify/email-smtp`. */
  readonly transport: EmailTransport;
  /** The sender of each email: the address of the account of the transport, and a display name. */
  readonly from: EmailAddress;
  /** This function tells if an address has the opt-in at a time. Only an address with the opt-in gets an email. */
  readonly optIn: (address: string, at: Instant) => boolean;
  /** The provider id of the mail service in `dependsOn`, for example `provider:gmail`. The default is `EMAIL_PROVIDER`. */
  readonly provider?: string | undefined;
  /** The time limit of one send. The default is 30 seconds. */
  readonly timeoutMs?: number | undefined;
  /** This function gives the time in milliseconds since the epoch. The default is `Date.now`. */
  readonly now?: (() => Instant) | undefined;
}

/** This function gives the descriptor of the channel. */
export function emailDescriptor(provider: string = EMAIL_PROVIDER): ChannelDescriptor {
  return {
    id: EMAIL_CHANNEL,
    title: "Email",
    dependsOn: [provider],
    uses: ["internet", "dns", "power"],
    breaksThrough: false,
    repeats: false,
    ack: "none",
    maxTitle: EMAIL_LIMITS.title,
    maxBody: EMAIL_LIMITS.body,
    why: WHY_LIMITS.push,
    address: EMAIL_ADDRESS,
  };
}

/**
 * This function gives the text of the email of a message: the body, the link and the why line. An empty line comes
 * before the link and before the why line. A field that the message does not have is not in the text.
 */
export function emailTextOf(message: Pick<Message, "body" | "url" | "why">): string {
  return [message.body, message.url, message.why === undefined ? undefined : `Why: ${message.why}`].filter((part) => part !== undefined && part !== "").join("\n\n");
}

/** This function gives the email of a message to one address. The subject is the title of the message. */
export function emailOf(message: Message, from: EmailAddress, address: string): EmailMessage {
  return { from, to: [{ address }], subject: message.title, text: emailTextOf(message), headers: EMAIL_HEADERS };
}

/**
 * This function gives the outcome of a failed send. A refusal of the keys gives `auth`. A message or an address that the
 * builder or the server refuses gives `refused`, because a send again gives the same refusal.
 */
export function emailFailureOf(failure: EmailFailure): Extract<SendOutcome, { readonly ok: false }> {
  const status = failure.status === undefined ? "" : ` (${String(failure.status)})`;
  switch (failure.kind) {
    case "connection":
      return { ok: false, kind: "network", message: "The email did not reach the mail server." };
    case "timeout":
      return { ok: false, kind: "timeout", message: "The mail server gave no answer in the time limit." };
    case "throttled":
      return { ok: false, kind: "rate-limited", message: `The mail server asks for a wait${status}.` };
    case "auth":
      return { ok: false, kind: "auth", message: `The mail server refused the keys of the sender${status}.` };
    case "refused":
      return { ok: false, kind: "refused", message: `The mail server refused the email${status}.` };
    case "invalid":
      return { ok: false, kind: "refused", message: "The email is not valid: the builder refused it." };
  }
}

/**
 * This function makes the procedures of the email channel.
 *
 * - `send` does not throw. It sends one email, and the escalation of the core sends a failed key again.
 * - `send` sends no email after its time `expires`, and no email to an address with no opt-in.
 * - `status` gives `accepted`, because a mail server tells nothing after its answer.
 * - `cancel` has nothing to stop, because the channel does not repeat a message.
 */
export function createEmailChannel(options: EmailChannelOptions): ChannelProcedures {
  const now = options.now ?? Date.now;
  const descriptor = emailDescriptor(options.provider);

  return {
    describe: () => descriptor,

    async send({ message, address }): Promise<SendOutcome> {
      const at = now();
      if (message.expires !== undefined && message.expires <= at) return { ok: false, kind: "expired", message: "The message expired before the send." };
      const to = address["address"] ?? "";
      if (to === "" || !options.optIn(to, at)) return { ok: false, kind: "consent", message: "The address is not on the opt-in list. The channel sent no email." };
      // The delivery key is a hex text, thus it is a valid local part of the `Message-ID`.
      const result = await sendEmail(options.transport, emailOf(message, options.from, to), { id: message.key, nowMs: at, timeoutMs: options.timeoutMs ?? EMAIL_SEND_TIMEOUT_MS });
      if (!result.ok) return emailFailureOf(result);
      return { ok: true, receipt: { id: result.id }, accepted: at };
    },

    status: () => Promise.resolve({ state: "accepted", at: now(), reason: "A mail server tells no state after its answer." }),

    cancel: () => Promise.resolve(),
  };
}
