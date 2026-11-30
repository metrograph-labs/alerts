---
"@mark1russell7/alerts": patch
---

The digest plan reads the deliveries and the holds of each incident from an index (AL-222). Before, each incident read each delivery of the person. The function `assess` keeps the assessment of the last time of each incident, person, list of places and policy. Thus the routes, the digest and the routes after a write of one delivery step assess each incident for each person one time. The plans and the assessments do not change.
