// @vitest-environment node

import { describe, expect, test } from "vitest"
import { createAdsConversionRuleRequest } from "@/features/ads/schema/conversion-rule"
import { createAdsConversionRulePublicRequest } from "@/features/ads/schema/public"

// The payload the legacy rule editor (removed; kept for API clients) sent: it
// never names a value source, whatever the event.
const uiPayload = (eventType: "lead" | "purchase") => ({
  channel: "messenger" as const,
  integrationMessengerId: "221",
  adAccountId: null,
  eventType,
  trigger: { type: "tagApplied" as const, tagIds: ["tag-1"] },
  markAs: eventType === "lead" ? "deal_won" : null,
  enabled: true,
})

describe("conversion rule create payloads that predate the value source", () => {
  test.each([
    ["the builder form", createAdsConversionRuleRequest],
    ["the public route", createAdsConversionRulePublicRequest],
  ])("%s still accepts a Lead or Purchase rule without a value source", (_name, schema) => {
    for (const eventType of ["lead", "purchase"] as const) {
      const parsed = schema.safeParse(uiPayload(eventType))

      expect(parsed.success).toBe(true)
      expect(parsed.data?.valueSource).toBeUndefined()
    }
  })
})
