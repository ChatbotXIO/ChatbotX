import { describe, expect, test } from "vitest"
import {
  aiCreditProgress,
  defaultAiCreditDates,
  formatAiCredit,
  formatExactAiCredit,
} from "@/features/ai-credit-usage/lib/format"
import { resolveHomeTemplatesView } from "@/features/workspaces/lib/home-templates-view"
import { homeTabs } from "@/features/workspaces/schema/home-search-params"

describe("AI credit home and display", () => {
  test("personal deep link survives an empty or failed template store", () => {
    expect(homeTabs).toContain("ai-credit")
    for (const status of ["ready", "failed"] as const) {
      expect(
        resolveHomeTemplatesView(
          { tab: "ai-credit", templateKey: null },
          { status, templateCount: 0, catalog: null, openedTemplate: null },
        ),
      ).toMatchObject({
        activeTab: "ai-credit",
        redirectToHome: false,
        panel: "none",
      })
    }
  })
  test("zero limits and over-limit usage never divide by zero or overflow the bar", () => {
    expect(aiCreditProgress("0", "0")).toEqual({ value: 0, over: false })
    expect(aiCreditProgress("0", "1")).toEqual({ value: 100, over: true })
    expect(aiCreditProgress("2", "3")).toEqual({ value: 100, over: true })
    expect(aiCreditProgress("2", "1")).toEqual({ value: 50, over: false })
  })
  test("decimal displays preserve precision and negative balances", () => {
    expect(formatAiCredit("9007199254740993.123456", "en")).toBe(
      "9,007,199,254,740,993.123",
    )
    expect(formatAiCredit("-0.000001", "en")).toBe(">-0.001")
    expect(formatAiCredit("0.000001", "vi")).toBe("<0,001")
    expect(formatAiCredit("-0.000000", "en")).toBe("0")
    expect(formatExactAiCredit("-0.000001", "en")).toBe("-0.000001")
    expect(formatExactAiCredit("9007199254740993.123456", "en")).toBe(
      "9,007,199,254,740,993.123456",
    )
    expect(formatAiCredit("0.300", "en")).toBe("0.3")
    expect(formatAiCredit("35.300001", "en")).toBe("35.3")
    expect(formatAiCredit("150.000001", "en")).toBe("150")
    expect(formatAiCredit("35.300001", "vi")).toBe("35,3")
    expect(formatExactAiCredit("35.300001", "en")).toBe("35.300001")
  })
  test("default range uses UTC even across local midnight", () => {
    expect(
      defaultAiCreditDates(7, new Date("2026-12-26T01:00:00+07:00")),
    ).toEqual({ from: "2026-12-19", to: "2026-12-25" })
  })
})
