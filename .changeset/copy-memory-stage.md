---
"@mark1russell7/alerts": minor
---

A copy watch has the new stage `memory` (AL-312). `CopyWatch` has the optional fields `memory` and `memoryLowSince`. The stage starts `MEMORY_LOW_LIMIT` (5 minutes) after the first read under the floor of the free memory of the host of the other copy. `copyMemoryAt` gives its time. The union `CopyStage` has a new member, thus an exhaustive record of the stages needs a new key.
