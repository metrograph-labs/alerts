# The fixtures of the source of Nasdaq Trader

- `tradehalts-20261129T005142Z.xml` is a real answer of the trade halts RSS feed at `https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts`. The name of the fixture is the UTC time of the field `Last-Modified` of the answer.
- The fixture keeps the text of the answer with no change. The answer had CRLF line ends, and the repository keeps LF line ends (`.gitattributes`). The answer starts with a byte order mark.
- The fixture has 27 items, and its field `numItems` is 27. 14 items are halts with the code `T1` of one day. 3 items have the code `H11`. 10 items have the code `T12`, and the oldest is from 2019.
- No item of the fixture has a resumption time, and no item is of a market-wide circuit breaker. The tests make those items in code, with no copy of the feed.
- Nasdaq owns the feed. The terms of the feed forbid a change of its text. The items name securities and companies, and no person.
