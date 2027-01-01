# @mark1russell7/alerts-format-nws

The formats of the US warning system: the event strings, the event codes, the region codes and the header of the weather radio. Each function is pure. A text that is not in the format gives `undefined`, and no function throws for it.

In each example, the comment gives the result as JSON. A test of the package runs each example.

## The events: P-VTEC

The Valid Time Event Code (P-VTEC) names one event of the NWS, and each message of the event has it. NWS Directive 10-1703 tells the format.

```ts
parseVtec("/O.NEW.KEWX.FF.W.0108.261108T1923Z-261108T2315Z/").office; // "KEWX"
formatVtec(parseVtec("/O.NEW.KEWX.FF.W.0108.261108T1923Z-261108T2315Z/")); // "/O.NEW.KEWX.FF.W.0108.261108T1923Z-261108T2315Z/"
vtecKeys([parseVtec("/O.NEW.KEWX.FF.W.0108.261108T1923Z-261108T2315Z/")], Date.UTC(2026, 10, 8)); // [{ "system": "vtec", "id": "KEWX.FF.W.0108.2026" }]
```

`vtecKeys` gives the keys that join the messages of one event. A test and a routine statement of a river give no key.

## The kinds: SAME codes and NWS codes

There are two systems of event codes with three letters, and they do not agree. Use the function of the system that the message names.

```ts
fromSameCode("TOR"); // { "code": "met.tornado", "label": "Tornado Warning", "significance": "warning" }
fromNwsCode("TOW"); // { "code": "met.tornado", "label": "Tornado Warning", "significance": "warning" }
fromSameCode("LEW").label; // "Law Enforcement Warning"
fromNwsCode("LEW").label; // "Lake Effect Snow Warning"
fromPhenomenon("FW", "W").label; // "Red Flag Warning"
resolveKind({ sameCode: "NWS", name: "Flood Warning" }).kind.code; // "met.flood"
```

`resolveKind` uses all the facts of a message: the VTEC first, then the NWS code, the SAME code and the event name.

The floods are the one stated difference. One SAME code and one event name are for more than one event, so they give the broad kind `met.flood`. The VTEC and the NWS code give the exact kind.

## The regions: UGC and SAME

```ts
countyUgcOfSame("048029"); // "TXC029"
sameOfCountyUgc("TXC029"); // "048029"
marineZoneOfSame("077650"); // "GMZ650"
containingCodes({ system: "ugc", code: "KSZ083" }); // [{ "system": "state", "code": "KS" }, { "system": "iso3166", "code": "US" }, { "system": "iso3166", "code": "US-KS" }]
```

## The header of the weather radio: SAME

A message of the weather radio sends its header three times. `voteSameHeader` corrects the errors of the three copies, and `parseSameHeader` reads the result. 47 CFR 11.31 tells the format. A header has no year, so `sameIssuedAt` finds the year from the time of the receipt.

```ts
parseSameHeader("ZCZC-WXR-TOR-029095+0030-1051700-KEAX/NWS-").event; // "TOR"
parseSameHeader("ZCZC-WXR-TOR-029095+0030-1051700-KEAX/NWS-").locations; // ["029095"]
sameIssuedAt({ day: 105, hour: 17, minute: 0 }, Date.UTC(2026, 3, 15, 17, 1)) === Date.UTC(2026, 3, 15, 17); // true
```

## The WEA messages

`WEA_EVENT_CODES` has the event codes of the warnings that can go to each phone. A later message of a warning can have a different code, so the list does not find it.

```ts
WEA_EVENT_CODES.includes("TOR"); // true
WEA_EVENT_CODES.includes("SVS"); // false
```
