import { afterEach, describe, expect, test, vi } from "vitest"
import { isAdsSyncEnabled } from "../src/ads-sync/keys"

describe("ADS_SYNC_ENABLED", () => {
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
      vi.stubEnv("ADS_SYNC_ENABLED", value)
      expect(isAdsSyncEnabled()).toBe(expected)
    })
  })
})
