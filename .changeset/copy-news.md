---
"@mark1russell7/alerts": patch
---

A `CopySettings` has the new optional field `news` (`CopyNews`): the news reader of one copy, with its monthly cap in US dollars and its geocoder. The new schema `copyNewsSchema` checks it. A copy with no field reads no news, as before.
