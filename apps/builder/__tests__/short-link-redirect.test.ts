// @vitest-environment node

import { SHORT_LINK_KINDS } from "@chatbotx.io/business/short-link"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveShortLinkCode: vi.fn(),
  env: { NEXT_PUBLIC_SHORT_LINK_URL: undefined as string | undefined },
}))

vi.mock("server-only", () => ({}))
vi.mock("@/env", () => ({ env: mocks.env }))
vi.mock("@/lib/oauth-broker", () => ({
  getBrokerOrigin: () => "https://app.test",
}))
vi.mock("@chatbotx.io/business/short-link", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveShortLinkCode: mocks.resolveShortLinkCode,
}))

const { buildShortLinkUrl, SHORT_LINK_ROUTES } = await import(
  "@/lib/short-link"
)
const { redirectShortLink } = await import("@/lib/short-link-redirect")

beforeEach(() => {
  vi.clearAllMocks()
  mocks.env.NEXT_PUBLIC_SHORT_LINK_URL = undefined
})

describe("short link routes", () => {
  test("match the business package's paths and variables", () => {
    for (const [kind, route] of Object.entries(SHORT_LINK_ROUTES)) {
      const business = SHORT_LINK_KINDS[kind as keyof typeof SHORT_LINK_KINDS]
      expect(route.path).toBe(business.path)
      expect(route.variablePrefix).toBe(business.variablePrefix)
    }
  })

  test("are served on the short domain when one is set, else the broker origin", () => {
    expect(buildShortLinkUrl("leaderboard", "15")).toBe(
      "https://app.test/lb/{{leaderboard_code:15}}",
    )
    mocks.env.NEXT_PUBLIC_SHORT_LINK_URL = "https://cbx.to/"
    expect(buildShortLinkUrl("minigame", "16")).toBe(
      "https://cbx.to/mg/{{minigame_code:16}}",
    )
    expect(buildShortLinkUrl("miniApp", "17", "Abc1234567")).toBe(
      "https://cbx.to/ma/Abc1234567",
    )
  })
})

describe("redirectShortLink", () => {
  const location = async (promise: Promise<Response>) => {
    const response = await promise
    expect(response.status).toBe(302)
    expect(response.headers.get("cache-control")).toBe("no-store")
    return response.headers.get("location")
  }

  test("a live code redirects to the tool page with the minted token", async () => {
    mocks.resolveShortLinkCode.mockResolvedValue({
      target: { kind: "minigame", id: "16" },
      token: "tok/en",
    })
    await expect(
      location(redirectShortLink("minigame", "Abc1234567")),
    ).resolves.toBe("https://app.test/minigames?minigameId=16&token=tok%2Fen")
    expect(mocks.resolveShortLinkCode).toHaveBeenCalledWith({
      kind: "minigame",
      code: "Abc1234567",
    })
  })

  test("an expired code opens the tool without a token", async () => {
    mocks.resolveShortLinkCode.mockResolvedValue({
      target: { kind: "miniApp", id: "17" },
      token: null,
    })
    await expect(
      location(redirectShortLink("miniApp", "Abc1234567")),
    ).resolves.toBe("https://app.test/mini-apps?id=17")
  })

  test("a bare id or the unfilled variable opens the tool anonymously", async () => {
    await expect(
      location(redirectShortLink("leaderboard", "15")),
    ).resolves.toBe("https://app.test/leaderboards?leaderboardId=15")
    await expect(
      location(
        redirectShortLink(
          "leaderboard",
          encodeURIComponent("{{leaderboard_code:15}}"),
        ),
      ),
    ).resolves.toBe("https://app.test/leaderboards?leaderboardId=15")
    expect(mocks.resolveShortLinkCode).not.toHaveBeenCalled()
  })

  test("an unknown code lands on the tool page without an id", async () => {
    mocks.resolveShortLinkCode.mockResolvedValue(null)
    await expect(
      location(redirectShortLink("minigame", "Zzz1234567")),
    ).resolves.toBe("https://app.test/minigames")
  })
})
