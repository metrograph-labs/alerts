import type { AssessReason, PlaceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { reasonText } from "./explain.ts";

const incident = { severity: "extreme", urgency: "immediate" } as const;
const place = (codes: readonly (readonly [string, string])[]): AssessReason => ({ kind: "place", place: "home" as PlaceId, codes: codes.map(([system, code]) => ({ system, code })) });

describe("the text of a place in the areas of an incident", () => {
  it("tells that the alert has no readable area when only the region of the source holds the place", () => {
    expect(reasonText(place([["source-region", "US"]]), incident)).toBe("The system cannot read the area of the alert, so the alert goes to each place in the region of its source: US.");
  });

  it("gives the codes of the area when they hold the place", () => {
    const text = reasonText(place([["ugc", "KSZ083"], ["source-region", "US"]]), incident);
    expect(text).toContain("KSZ083.");
    expect(text).not.toContain("US.");
  });
});
