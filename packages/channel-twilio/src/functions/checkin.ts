/**
 * The press Function of the check-in reminders (AL-273). The server of Twilio operates the bundle of this file at the path `/checkin`.
 */

import { checkInRuntimeHandler, twilioGlobals, type RuntimeHandler } from "../twilio-runtime.ts";

/** The handler of the press Function of the check-in reminders. The fetch of the runtime of Node posts the check-in. */
export const handler: RuntimeHandler = checkInRuntimeHandler(twilioGlobals, (url, init) => fetch(url, init));
