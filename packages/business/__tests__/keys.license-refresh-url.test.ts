import { afterEach, describe, expect, test } from "vitest"
import { keys } from "../src/keys"

describe("LICENSE_REFRESH_URL (S4)", () => {
  const original = process.env.LICENSE_REFRESH_URL

  afterEach(() => {
    if (original === undefined) {
      delete process.env.LICENSE_REFRESH_URL
    } else {
      process.env.LICENSE_REFRESH_URL = original
    }
  })

  test("accepts a URL ending in /refresh", () => {
    process.env.LICENSE_REFRESH_URL = "https://vendor.test/api/licenses/refresh"
    expect(keys().LICENSE_REFRESH_URL).toBe(
      "https://vendor.test/api/licenses/refresh",
    )
  })

  test("refuses any other URL, so vendor actions never hit the refresh endpoint", () => {
    process.env.LICENSE_REFRESH_URL = "https://vendor.test/api/licenses/renew"
    expect(() => keys()).toThrow()
  })
})
