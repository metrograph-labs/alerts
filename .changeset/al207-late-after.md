---
"@mark1russell7/alerts": patch
---

The health machine has the knob `late_after` (`HealthOptions.lateAfter`, default `DEFAULT_LATE_AFTER`, 2). A source is `silent` for old data only after `lateAfter` canary checks in a row find old data. `HealthTrack.lates` holds the count. One late check thus sends no notice (AL-207).
