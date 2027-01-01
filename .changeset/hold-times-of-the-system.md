---
"@mark1russell7/alerts": patch
---

A notice of the system itself goes to the daily digest first. It goes to the phone when its fault holds for the time of its rule, or when a warning cannot go out. The rules are data: `DEFAULT_SYSTEM_HOLDS`, the type `SystemHold`, the schema `systemHoldSchema` and the function `systemHoldOf`. The configuration has the new optional field `systemHolds`. The snapshot of `systemReports` takes the rules in the new optional field `holds`, and without it each report stays as before. New optional fields: `down` and `candidates` of the snapshot and `holdAt` of the step. New constants: `HOLD_PARAMETER`, `SYSTEM_HOLD`, `FUNCTION_HOLD` and `BLOCKED_HOLD`. A digest also tells each fault that ended in its hold time.
