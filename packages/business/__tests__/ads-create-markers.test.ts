import { describe, expect, test } from "vitest"
import {
  carriesMarkerOf,
  markedNameOf,
  markerOf,
  markerPrefixOf,
  stripMarker,
} from "../src/ads-create/markers"

describe("create markers", () => {
  const base = { name: "Spring sale", requestId: "123", stepIndex: 2 }

  test("the marker is written at the end of the name and removed for the seller", () => {
    const marked = markedNameOf({ ...base, attempt: 1 })
    expect(marked).toBe("Spring sale [cbx:123.2.1]")
    expect(stripMarker(marked)).toBe("Spring sale")
    expect(stripMarker("No marker here")).toBe("No marker here")
  })

  test("every attempt of a step carries a marker that starts with the step's prefix", () => {
    for (const attempt of [1, 2, 7]) {
      expect(
        markerOf("123", 2, attempt).startsWith(markerPrefixOf("123", 2)),
      ).toBe(true)
    }
    expect(markerOf("123", 20, 1).startsWith(markerPrefixOf("123", 2))).toBe(
      false,
    )
  })

  test("a lookup matches the exact name with a marker of that step only", () => {
    const match = (vendorName: string) =>
      carriesMarkerOf({ vendorName, ...base })
    expect(match("Spring sale [cbx:123.2.1]")).toBe(true)
    expect(match("Spring sale [cbx:123.2.4]")).toBe(true)
    // another step, another request, another name, a marker not at the end
    expect(match("Spring sale [cbx:123.3.1]")).toBe(false)
    expect(match("Spring sale [cbx:124.2.1]")).toBe(false)
    expect(match("Spring sale 2 [cbx:123.2.1]")).toBe(false)
    expect(match("[cbx:123.2.1] Spring sale")).toBe(false)
  })
})
