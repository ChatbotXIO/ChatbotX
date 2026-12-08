import { describe, expect, test } from "vitest"
import {
  conversionsDestinationPath,
  destinationsReturnQuery,
  parseDestinationDeepLink,
} from "@/features/conversions/lib/destination-path"

describe("conversionsDestinationPath", () => {
  test("opens the destination list, a drawer, a wizard step or a status filter", () => {
    expect(conversionsDestinationPath("7")).toBe(
      "/space/7/conversions/destinations",
    )
    expect(conversionsDestinationPath("7", "meta:messenger:1")).toBe(
      "/space/7/conversions/destinations?destination=meta%3Amessenger%3A1",
    )
    expect(
      conversionsDestinationPath("7", "meta:messenger:1", { step: "live" }),
    ).toBe(
      "/space/7/conversions/destinations?destination=meta%3Amessenger%3A1&step=live",
    )
    expect(
      conversionsDestinationPath("7", undefined, {
        classification: "needsAttention",
      }),
    ).toBe("/space/7/conversions/destinations?classification=needsAttention")
  })

  test("never carries a step without a destination", () => {
    expect(conversionsDestinationPath("7", undefined, { step: "live" })).toBe(
      "/space/7/conversions/destinations",
    )
  })
})

describe("parseDestinationDeepLink", () => {
  test("reads a valid destination and step", () => {
    expect(
      parseDestinationDeepLink({
        destination: "meta:messenger:1",
        step: "testSend",
      }),
    ).toEqual({ destinationKey: "meta:messenger:1", step: "testSend" })
  })

  test("ignores an unknown step but keeps the destination", () => {
    expect(
      parseDestinationDeepLink({
        destination: "meta:messenger:1",
        step: "nope",
      }),
    ).toEqual({ destinationKey: "meta:messenger:1", step: null })
  })

  test("ignores an invalid destination, and its step with it", () => {
    expect(
      parseDestinationDeepLink({ destination: "x".repeat(300), step: "live" }),
    ).toEqual({ destinationKey: null, step: null })
    expect(
      parseDestinationDeepLink({ destination: null, step: "live" }),
    ).toEqual({
      destinationKey: null,
      step: null,
    })
  })
})

test("the return query keeps the page's filters and replaces its open surface", () => {
  expect(
    destinationsReturnQuery(
      "?classification=needsAttention&q=shop&destination=meta%3Aa%3A1&step=rules&edit=meta%3Aa%3A2",
      { edit: "meta:whatsapp:7" },
    ),
  ).toBe("classification=needsAttention&q=shop&edit=meta%3Awhatsapp%3A7")
})
