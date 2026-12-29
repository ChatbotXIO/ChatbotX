import { describe, expect, test } from "vitest"
import { discardQuarantinedLeadInputSchema } from "../src/ads-lead/schema"

describe("discardQuarantinedLeadInputSchema", () => {
  test("accepts a bigint id and refuses text and ids that overflow a bigint", () => {
    expect(
      discardQuarantinedLeadInputSchema.safeParse({
        leadId: "1234567890123456",
      }).success,
    ).toBe(true)
    for (const leadId of ["abc", "", "9223372036854775808", "12 3"]) {
      expect(
        discardQuarantinedLeadInputSchema.safeParse({ leadId }).success,
      ).toBe(false)
    }
  })
})
