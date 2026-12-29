// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  checkApiRateLimit: vi.fn(async () => ({ limited: false, retryAfter: 1 })),
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  checkApiRateLimit: mocks.checkApiRateLimit,
}))

const { BUNDLE_START_RULES, isLimitedByIp, isLimitedByLink } = await import(
  "../src/features/connect-links/lib/bundle-rate-limit"
)

const TOKEN = `cbx_clb_${"e".repeat(43)}`
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/

beforeEach(() => {
  vi.clearAllMocks()
})

describe("bundle rate limits", () => {
  test("the per-link bucket is keyed by a digest, so the token never reaches the limiter", async () => {
    await isLimitedByLink(BUNDLE_START_RULES.link, TOKEN)

    const [call] = mocks.checkApiRateLimit.mock.calls[0] as unknown as [
      { key: string },
    ]
    expect(call.key).toMatch(SHA256_HEX_PATTERN)
    expect(JSON.stringify(mocks.checkApiRateLimit.mock.calls)).not.toContain(
      TOKEN,
    )
  })

  test("the per-address bucket uses the visitor address", async () => {
    await isLimitedByIp(
      BUNDLE_START_RULES.ip,
      new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }),
    )
    expect(mocks.checkApiRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ key: "203.0.113.9" }),
    )
  })

  test("reports a limited bucket", async () => {
    mocks.checkApiRateLimit.mockResolvedValueOnce({
      limited: true,
      retryAfter: 5,
    })
    expect(await isLimitedByLink(BUNDLE_START_RULES.link, TOKEN)).toBe(true)
  })
})
