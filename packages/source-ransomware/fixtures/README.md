# Fixtures

The two files of this folder are synthetic. They have the shape of the real answers of 2026-11-29, but each name of a victim is invented.

- `ransomlook-recent-synthetic.json` has the shape of the answer of `https://www.ransomlook.io/api/recent`.
- `ransomfeed-rss-complete-synthetic.xml` has the shape of the answer of `https://feeds.ransomfeed.it/rss-complete.php`.

## Why the fixtures are synthetic

A real answer names real victims of crimes. The text of a post of a leak site can also hold personal data. Thus the fixtures hold no real answer.

- Each name of an organization is an invented name, for example `Northwind Analytics`. No fixture names a person.
- The fields `description`, `magnet` and `screen` hold the marker text `SYNTHETIC-TEXT-NOT-KEPT`. The tests make sure that no claim and no observation keeps such a field.
- Each id and each hash code is a run of zeros with a small number at the end.
- The names of the groups and the template of the text of Ransomfeed are as in the real answers.

## The items that test a failure

- `Hidden Example Co` is private in RansomLook. It gives no claim.
- `No Id Example Co` has no `misp_uuid`, and `Bad Time Example Co` has no valid time. They give no claim.
- `Bad Zone Example Co` has a time zone that the reader does not know. It gives no claim.
- `Wingtip Toys` and `Woodgrove Foods` are older than 7 days. They give no observation.
- Five victims are in the two files, so the merge puts their reports in five incidents.
