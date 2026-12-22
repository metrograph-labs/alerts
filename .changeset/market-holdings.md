---
"@mark1russell7/alerts": patch
---

A `PersonConfig` has the new optional field `holdings` (`HoldingsConfig`): the securities, the banks, the currencies and the price series of a person. The load adds each one to the watched subjects (`watchWithHoldings`), in the systems of `HOLDING_SYSTEMS`. The new schema `holdingsConfigSchema` checks the names. A person with no field keeps the same watch as before.
