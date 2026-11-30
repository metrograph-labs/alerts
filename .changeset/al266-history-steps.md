---
"@mark1russell7/alerts": patch
---

The new function `historySteps` gives the work of `historyPayload` as short steps. A caller does the steps in slices, thus one read of a long history does not hold the event loop (AL-266).
