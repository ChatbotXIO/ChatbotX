import { describe, expect, test } from "vitest"
import { googleAdsConversionStatus } from "../src/conversions/event-sources"

// The raw-value -> Conversions-value maps are `satisfies Record<Raw, Normalized>`,
// so the compiler already rejects a missing, stale or out-of-enum entry. Only the
// meaning of Google's two in-progress states needs a test.
describe("Google Ads status normalization", () => {
  test("Google's two in-progress states stay apart: processed is the confirmed one", () => {
    expect(googleAdsConversionStatus.processed).toBe("sent")
    expect(googleAdsConversionStatus.sent).toBe("processing")
  })
})
