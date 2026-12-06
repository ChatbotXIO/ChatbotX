import { adsConversionRuleErrors } from "@chatbotx.io/business/ads-conversion/errors"
import { describe, expect, test } from "vitest"
import {
  batchRejectionKey,
  batchRejectionLabelKey,
  summarizeBatch,
} from "@/features/conversions/lib/rule-apply"
import {
  ruleRefusalMessageKey,
  ruleRefusalOf,
  ruleRefusals,
} from "@/features/conversions/lib/rule-errors"

describe("rule apply", () => {
  test("a preview and a result group destinations the same way", () => {
    const groups = summarizeBatch([
      { destinationKey: "a", status: "wouldCreate" },
      { destinationKey: "b", status: "created", ruleId: "1" },
      { destinationKey: "c", status: "alreadyExists", ruleId: "2" },
      { destinationKey: "d", status: "rejected" },
    ])
    expect(groups.create).toHaveLength(2)
    expect(groups.existing).toHaveLength(1)
    expect(groups.rejected).toHaveLength(1)
  })

  test("an unknown rejection code reads as a generic message", () => {
    expect(batchRejectionLabelKey("destinationNotConnected")).toContain(
      "destinationNotConnected",
    )
    expect(batchRejectionLabelKey("somethingNew")).toContain("other")
  })

  test("every rejection a batch can report reads as its own message, a new code reads as a generic one", () => {
    const codes = [
      "destinationNotFound",
      "destinationNotConnected",
      ...Object.keys(adsConversionRuleErrors).filter(
        (key) => key !== "ruleVersionConflict",
      ),
    ]
    for (const code of codes) {
      expect(batchRejectionLabelKey(code)).toBe(
        batchRejectionKey[code as keyof typeof batchRejectionKey],
      )
    }
    expect(batchRejectionLabelKey("frequencyNotSupported")).not.toContain(
      "other",
    )
  })

  test("a refusal the member can act on is told apart, any other failure is not a refusal", () => {
    for (const key of ruleRefusals) {
      expect(ruleRefusalMessageKey[key]).toBeTruthy()
    }
    for (const key of ruleRefusals) {
      if (key !== "destinationNotFound") {
        expect(ruleRefusalOf(adsConversionRuleErrors[key].code)).toBe(key)
      }
    }
    expect(ruleRefusalOf("destinationNotFound")).toBe("destinationNotFound")
    expect(ruleRefusalOf("boom")).toBeNull()
    expect(ruleRefusalMessageKey.ruleVersionConflict).toContain("conflict")
  })
})
