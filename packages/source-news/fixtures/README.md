# The fixtures of the news source

- `artlist.json` is a synthetic answer of the GDELT DOC 2.0 API in the mode `ArtList` with the format `json`.
- The fields of each article come from the documentation of the DOC API: `url`, `url_mobile`, `title`, `seendate`, `socialimage`, `domain`, `language` and `sourcecountry`.
- The tests did not call the API for this file. This project wrote each article.
- The articles name no person and no real place. Each domain ends in `.example`, a name that RFC 2606 keeps for tests.
- Three articles have hazard terms: a flash flood, a wildfire and an earthquake. The free rules flag them.
- One article has no hazard term: the free rules drop it, and no model reads it.
- The last entry has no valid URL. The reader counts it as a bad entry.
