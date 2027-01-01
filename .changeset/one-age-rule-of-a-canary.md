---
"@mark1russell7/alerts": patch
---

One function has the age rule of a canary. New: `ageCanary`, its input `CanaryAge` and the constant `CANARY_CLOCK_SHARE`. An item older than its limit fails as late. An item with a time after the fetch now fails too, when the difference is more than a tenth of the limit: a clock is wrong, and the check cannot tell the age.
