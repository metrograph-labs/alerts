---
"@mark1russell7/alerts-runtime": patch
---

The swap back after failed starts keeps its count of stops in the file `host/swap-count.json`. Thus a stop of the unit does not start the count again. The span of the swap back holds the first stop (AL-246).
