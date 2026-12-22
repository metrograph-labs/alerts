---
"@mark1russell7/alerts": patch
---

One record tells the hold of the send limit for each person of the same incident, level, episode and time: the new optional field `EscalationHold.others`, with `personsOfHold`, `groupHolds` and `HOLD_PERSONS`. `limitRoutes` gives such records, and `limitRoutes`, `heldPersons` and `planDigests` read them. A burst of 1,000 incidents for 1,000 persons gives 994 records, not 994,000.
