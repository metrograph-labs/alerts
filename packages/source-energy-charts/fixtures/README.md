# The fixtures of the Energy-Charts source

- `frequency-20261118T0313Z.json` holds the real bytes of the answer to `https://api.energy-charts.info/v2/frequency?region=DE-Freiburg&start=1794971249&end=1794971549`. The API sent it at 2026-11-18 03:13:30 UTC.
- That query asks for the 5 minutes from 03:07:29 UTC to 03:12:29 UTC. The answer has 263 values, one for each second from 03:07:29 UTC to 03:11:51 UTC, with no `null`.
- Thus the newest value of that answer was 99 seconds old. The minutes 03:08, 03:09 and 03:10 are complete.
- `frequency-20250428T1028Z.json` holds the real bytes of the answer to `https://api.energy-charts.info/v2/frequency?region=DE-Freiburg&start=1745836080&end=1745836680`. The API sent it at 2026-11-18 03:31:05 UTC.
- That query asks for the 10 minutes from 2025-04-28 10:28 UTC to 10:38 UTC. At 10:33 UTC, the grid of the Iberian Peninsula separated from Continental Europe and lost its power.
- In the minute of 10:33 UTC, the frequency falls to 49.844 Hz. The lowest values of the 5 minutes before are 49.9656 Hz or more.
- Each answer had `Content-Type: application/json` and ends with `}` and no line break. The answer of 2025 had no `ETag` and no `Last-Modified`.
- The answers give the license in the field `license`: CC BY 4.0. The credit that the license asks for is "energy-charts.info".
- The values are measures of the grid frequency. They contain no personal data.
- No fixture holds the hourly file of the web server, because its terms limit a new publication. The tests make a file of the same form (`src/file.test.ts`).
- A read of 2027-01-01 12:43:38 UTC gave the form of `https://www.energy-charts.info/charts/frequency/data/de/day_2027_01_01_13.json`. The file is a list with one series. `xAxisValues` has the time of each second in milliseconds, and `data` has its value.
- The seconds of that file started at 12:15:00 UTC and ended at 12:42:54 UTC. The file of the hour before held 11:15:00 to 12:30:00 UTC. The file `day_2026_07_01_12.json` had the same span in summer, thus the name is the hour in UTC.
- The server wrote the file each minute, at second 57 to 59. Its newest second was 5 seconds older than the write. Each answer had an `ETag` and a `Last-Modified`.
- `no-content-404.txt` holds the body of an answer with the status 404. A query of 2026-11-30 for 22:27 UTC to 22:57 UTC got it.
- The body has 20 bytes and no line break. The API gives this answer when the window has no rows yet. The headers were not kept.
- At 23:29 UTC, the same query got the status 200 and the values of each second. Thus the 404 tells of a gap that fills later, not of a refusal.
