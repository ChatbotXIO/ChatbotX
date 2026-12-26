// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `translated:${key}`,
}))
vi.mock("@chatbotx.io/business/ads-analytics/network-visibility", () => ({
  adsNetworkHiddenErrorCode: "adsNetworkHidden",
}))

const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { withTranslatedNetworkHidden } = await import(
  "@/features/ads-connect/lib/translate-network-hidden"
)

describe("withTranslatedNetworkHidden", () => {
  test("a new connection of a hidden network is refused in the person's language, keeping its code and status", async () => {
    await expect(
      withTranslatedNetworkHidden(() =>
        Promise.reject(
          new ChatbotXException("English text", "adsNetworkHidden", 403),
        ),
      ),
    ).rejects.toMatchObject({
      message: "translated:ads.errors.networkHidden",
      code: "adsNetworkHidden",
      httpStatusCode: 403,
    })
  })

  test("any other failure passes through unchanged, and a success returns its value", async () => {
    const other = new ChatbotXException("Other", "notFound", 404)
    await expect(
      withTranslatedNetworkHidden(() => Promise.reject(other)),
    ).rejects.toBe(other)
    await expect(withTranslatedNetworkHidden(async () => 7)).resolves.toBe(7)
  })
})
