# The fixtures of the NDW source

- `actueel-beeld-20261125T0112Z.xml` holds real text of the file `https://opendata.ndw.nu/actueel_beeld.xml.gz` after gunzip. NDW wrote it at 2026-11-25 01:12:00 UTC.
- The full file had 3.5 MB of XML. The fixture keeps its envelope and the first situation of six different classes. Each situation is real text with no change.
- The fixture holds 8 situation records. Each record has the status `definedByValidityTimeSpec` and is valid at the time of the publication.
- The records of the fixture are 2 closures, 1 vehicle obstruction and 5 records of the group `other`: lane management, speed management and the swing of a bridge.
- The publication time has nine digits of a second: `2026-11-25T01:12:00.002329901Z`.
- The open data of NDW is under the license CC0 1.0. The records are facts about roads. They contain no personal data.
- The closure `NDW18_0140b614-b73b-4b72-a87e-98c9f9e7a9d5` has a line of 3 points, and the vehicle obstruction has one point. These 2 records give a report near a place.
- The second closure names only a location code with no coordinate. Thus it gives no report.

# The boundaries of the provinces

- The file `src/province-shapes.ts` holds the simplified boundaries of the 12 provinces of the Netherlands. The script `scripts/province-shapes.ts` writes it. Do not edit it by hand.
- The source is the layer `provinciegebied` of BRK Bestuurlijke Gebieden of the Kadaster. The Kadaster derives the layer from the Basisregistratie Kadaster (BRK).
- The read was on 2026-12-01: one GET of `https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/provinciegebied/items?f=json&limit=20`, the OGC API of PDOK. The layer had the date 2026-01-28.
- The `robots.txt` of `api.pdok.nl` permits this path. The answer had 12 features in CRS84 (WGS 84 longitude and latitude), 5.5 MB of GeoJSON and 142,955 positions.
- The data is under the license CC BY 4.0 (`https://creativecommons.org/licenses/by/4.0/`). The attribution is "Kadaster, BRK Bestuurlijke Gebieden".
- The script simplifies the 12 regions together with `simplifyRegions` of `@mark1russell7/geo`, with a tolerance of 0.1 km. Thus a shared border stays one border, with no gap and no overlap.
- Each removed position is at most 0.1 km from the result. Each coordinate has 5 decimals, approximately 1 m. The file has 3,597 positions and approximately 70 kB.
- The boundaries include the inland waters, the Wadden Sea and the Westerschelde. A point in the North Sea or out of the country is in no province.
- To make the file again, read the layer to a file and start `node scripts/province-shapes.ts <file> <date of the read>`.
