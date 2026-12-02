---
"@mark1russell7/alerts-runtime": patch
---

The runtime has `jointWindowRead`: the joint down share of a fixed window, with spans that do not count. It also gives the down share of each copy, their product and the excess, each with a bootstrap interval over the days of the window. The script `measure-uptime.ts` has the options `--from`, `--to` and `--exclude` for this read.
