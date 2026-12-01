---
"@mark1russell7/alerts": patch
---

Each step of `historySteps` is short at each size of the merge state (AL-266). The loops over all the reports, the end marks and the regions end a step after each `HISTORY_STEP_ITEMS` items. The groups come from the incidents of the full state, which a pass of the same state keeps. New: `reportLookup`, and `foreignIncidents` also takes a lookup by id.
