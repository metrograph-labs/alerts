---
"@mark1russell7/alerts": patch
---

`ScorePriors` has the optional field `causeRates`: the national deaths of one person in one year from each cause (`CauseRate`, `RateRead`, `causeRateSchema`, `rateReadSchema`). The committed priors have the rate of unintentional CO poisoning, 1.5 per million persons in one year (CDC, MMWR 56(50), 2007). A planner uses it as a bound: no step of one person averts more deaths of a cause than this rate.
