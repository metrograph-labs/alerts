# Fixtures

The two files of this folder are synthetic. They have the shape of the real answers of 2026-11-28, but each name of an organization is invented.

- `ca-ag-list-export-synthetic.csv` has the shape of the answer of `https://oag.ca.gov/privacy/databreach/list-export`: three quoted columns, `CRLF` line ends, the newest notice first. The name of the second column has two spaces before `(if known)`, as in the real answer.
- `wa-sb4j-ca4h-synthetic.json` has the shape of the answer of `https://data.wa.gov/resource/sb4j-ca4h.json`: a JSON array of rows, with each field of the real rows.

## Why the fixtures are synthetic

The real lists name real organizations, each in a legal notice of a breach. A fixture does not keep such names. A test does not need them.

- Each name of an organization is an invented name, for example `Contoso Pharmacy`. No fixture names a person.
- Each id, each date and each count is invented.

## The rows that test a case

- `Contoso Pharmacy, Inc.` of California and `Contoso Pharmacy` of Washington give the first date of one breach. The merge puts the two reports in one incident.
- The two `Northwind Analytics LLC` rows are equal. They give one notice.
- The row with no name and the `Proseware Clinic` row with the date `13/45/2026` give no notice.
- `A. Datum Corporation` has a reported date after the time of the tests. It gives no observation.
- `Adventure Works Cycles`, `Alpine Ski House` and the Washington row of `Proseware Clinic` are older than 30 days. They give no observation.
- The Washington row `26298` has no name. It gives no notice.
- Seven organizations have a recent notice, so the merge puts the eight reports in seven incidents.
