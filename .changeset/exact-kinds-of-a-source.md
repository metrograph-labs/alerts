---
"@mark1russell7/alerts": minor
---

A source can claim exact codes, and the coverage examines each kind of danger to life. New: the optional field `SourceDescriptor.exact`, the list `DANGER_TO_LIFE_CODES`, the function `coverageKinds` and the kind `system.coverage.life-safety` (`LIFE_COVERAGE_KIND`). With `coverageGroups` and `losses`, `systemReports` puts the gaps of danger to life of one place and one grade in one line. A source with no `exact` has prefixes as before.

The function `coverageStops` and the field `SystemSnapshot.stops` give a new line to the loss of the last source of such a kind, also when a line of a smaller gap is open.

Change a rule that names one kind of danger to life. With `coverageGroups` and `losses`, the gaps of two or more kinds of danger to life have the kind `system.coverage.life-safety`. Thus a rule or a mute for `system.coverage.met.tornado` does not match such a line. Name `system.coverage.life-safety` or `system.coverage` in it too.
