import { adsConversionRuleErrors } from "@chatbotx.io/business/ads-conversion/errors"
import { describe, expect, test } from "vitest"
import { summarizeBatch } from "@/features/conversions/lib/rule-apply"
import {
  batchRejectionLabelKey,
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
        (key) => key !== "ruleVersionConflict" && key !== "destinationFailed",
      ),
    ]
    for (const code of codes) {
      expect(batchRejectionLabelKey(code)).not.toBe(
        "conversions.rule.apply.rejected.other",
      )
    }
    expect(batchRejectionLabelKey("frequencyNotSupported")).not.toContain(
      "other",
    )
    expect(batchRejectionLabelKey("invalidRule")).toBe(
      "conversions.rule.apply.rejected.invalidRule",
    )
  })

  test("a refusal the member can act on is told apart, any other failure is not a refusal", () => {
    for (const key of ruleRefusals) {
      expect(ruleRefusalMessageKey[key]).toBeTruthy()
    }
    // Rule errors carry their own code; destination and value issues use their name as the code.
    const ruleErrorCodes: Partial<Record<string, { code: string }>> =
      adsConversionRuleErrors
    for (const key of ruleRefusals) {
      expect(ruleRefusalOf(ruleErrorCodes[key]?.code ?? key)).toBe(key)
    }
    expect(ruleRefusalOf("boom")).toBeNull()
    expect(ruleRefusalMessageKey.ruleVersionConflict).toContain("conflict")
  })
})
