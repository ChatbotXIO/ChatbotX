import { afterEach, describe, expect, test, vi } from "vitest"
import { isAdsAttentionEnabled } from "../src/ads-attention/keys"

describe("ADS_ATTENTION_ENABLED", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe.each([
    ["validated", "false"],
    ["not validated (SKIP_ENV_CHECK)", "true"],
  ])("%s", (_mode, skipEnvCheck) => {
    test.each([
      [undefined, true],
      ["true", true],
      ["false", false],
    ])("%s reads as %s", (value, expected) => {
      vi.stubEnv("SKIP_ENV_CHECK", skipEnvCheck)
      vi.stubEnv("ADS_ATTENTION_ENABLED", value)
      expect(isAdsAttentionEnabled()).toBe(expected)
    })
  })
})
