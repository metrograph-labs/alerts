---
"@mark1russell7/alerts": patch
---

The system reports have a memory watch of the host of each copy (AL-285). A free memory below the floor for the hold time gives the line `memory/low`, and each new out-of-memory stop gives the line `memory/kill`. The field `memory` of the copy settings sets the floor and the hold time.
