import { ORPCError } from "@orpc/client"
import { describe, expect, test } from "vitest"
import { adAccountNotReadyReason } from "@/features/ads-campaign/lib/ad-account-blocker"

describe("adAccountNotReadyReason", () => {
  test("reads the reason of an adAccountNotReady answer", () => {
    const error = new ORPCError("adAccountNotReady", {
      status: 422,
      data: { reason: "noPaymentMethod" },
    })

    expect(adAccountNotReadyReason(error)).toBe("noPaymentMethod")
  })

  test.each([
    new ORPCError("adAccountNotReady", { status: 422, data: { reason: "x" } }),
    new ORPCError("partnershipBudgetInvalid", { status: 422 }),
    new Error("boom"),
  ])("is null for anything else", (error) => {
    expect(adAccountNotReadyReason(error)).toBeNull()
  })
})
