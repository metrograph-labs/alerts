---
"@mark1russell7/alerts": patch
---

A loss of the coverage with no active threat has a hold time before it is severe. Before that, its report is `minor`, and it sends no push. The snapshot of `systemReports` takes the starts of the losses in the new optional field `losses`, and without it each report stays as before. The configuration has the new optional field `coverageHold`, and its default is 5 minutes (`DEFAULT_COVERAGE_HOLD`). New exports: `coverageLosses`, `CoverageLoss`, `CoverageLossInput`, `coverageHoldAt` and `downSince`. `gapGrade` has the new optional parameter `held`.
