---
"@mark1russell7/alerts": patch
---

One function gives the state of a region code. New: `stateOfCode`. It reads the systems `state`, `ugc`, `ugc-fire`, `same`, `fips` and `iso3166`. The states of a watch and the county rule of an assessment use it, so a state code that is not a state is no state of a watch. `STATE_FIPS` and `STATE_POSTAL` now have the three countries of the free association: `FM` (64), `MH` (68) and `PW` (70).
