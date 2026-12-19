import { TiktokAdsException } from "@chatbotx.io/integration-tiktok-ads"
import { beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  exchangeAuthCode: vi.fn(),
  listAdvertisers: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-tiktok-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-tiktok-ads")
  >()),
  exchangeAuthCode: api.exchangeAuthCode,
  listAdvertisers: api.listAdvertisers,
}))

const { exchangeTiktokAdsGrant } = await import("../tiktok-exchange")

const APP = { appId: "app-1", secret: "secret-1" }
const TOKEN_GRANT = {
  auth: { accessToken: "tok" },
  scopes: [4, 2],
  advertiserIds: ["111", "222"],
}

describe("exchangeTiktokAdsGrant", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.exchangeAuthCode.mockResolvedValue(TOKEN_GRANT)
  })

  it("returns the token, the scope ids as given and the named advertisers", async () => {
    api.listAdvertisers.mockResolvedValue([
      { advertiserId: "111", name: "Shop" },
    ])

    await expect(exchangeTiktokAdsGrant(APP, "code")).resolves.toEqual({
      auth: { accessToken: "tok" },
      scopes: [4, 2],
      advertisers: [{ advertiserId: "111", name: "Shop" }],
    })
    expect(api.exchangeAuthCode).toHaveBeenCalledWith(APP, "code")
    expect(api.listAdvertisers).toHaveBeenCalledWith(APP, "tok")
  })

  it("keeps the connection when listing fails, naming advertisers by the token response ids", async () => {
    api.listAdvertisers.mockRejectedValue(
      new TiktokAdsException("down", 50_000),
    )

    await expect(exchangeTiktokAdsGrant(APP, "code")).resolves.toEqual({
      auth: { accessToken: "tok" },
      scopes: [4, 2],
      advertisers: [
        { advertiserId: "111", name: "111" },
        { advertiserId: "222", name: "222" },
      ],
    })
  })

  it("does not list advertisers when the code is rejected", async () => {
    api.exchangeAuthCode.mockRejectedValue(
      new TiktokAdsException("Invalid auth_code", 40_002),
    )

    await expect(exchangeTiktokAdsGrant(APP, "bad")).rejects.toBeInstanceOf(
      TiktokAdsException,
    )
    expect(api.listAdvertisers).not.toHaveBeenCalled()
  })
})
