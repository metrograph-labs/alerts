---
"@mark1russell7/alerts": patch
---

A check-in drill can ask its contacts for an acknowledgment. The new field `receipt` of `CheckInConfig` gives the message to a contact the level `life-safety` and an expiry after 5 minutes (`CHECK_IN_RECEIPT_TIME`). `checkInProblems` refuses the field on a check-in that is not a drill.
