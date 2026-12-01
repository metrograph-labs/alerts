/**
 * The press Function of the check-in reminders (AL-273, AL-278). The server of Twilio operates the bundle of this file at the path `/checkin`.
 */

import { checkInRuntimeHandler, twilioGlobals, type CheckInRuntimeHandler } from "../twilio-runtime.ts";

/** The handler of the press Function of the check-in reminders. The client of the runtime writes the press to Twilio Sync. */
export const handler: CheckInRuntimeHandler = checkInRuntimeHandler(twilioGlobals);
