import { FacebookAdsException } from "@chatbotx.io/integration-facebook-ads"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  exchangeCode: vi.fn(),
  exchangeLongLived: vi.fn(),
  getUserId: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  exchangeCodeForToken: mocks.exchangeCode,
  exchangeLongLivedToken: mocks.exchangeLongLived,
  getAppScopedUserId: mocks.getUserId,
}))

const { AdsCodeConsumedError, exchangeAdsGrant } = await import("../exchange")

const CONFIG = { clientId: "c", clientSecret: "s" }
const network = () =>
  new FacebookAdsException("reset", 400, "facebookAdsError", null, "network")

describe("exchangeAdsGrant", () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it("returns the long-lived token as an auth value", async () => {
    mocks.exchangeCode.mockResolvedValue("short")
    mocks.exchangeLongLived.mockResolvedValue({
      accessToken: "long",
      expiresIn: 3600,
    })

    const grant = await exchangeAdsGrant(CONFIG, "code", "https://cb")

    expect(grant.auth).toMatchObject({ accessToken: "long" })
    expect(grant.tokenExpiresAt).toBeInstanceOf(Date)
  })

  it("returns the Facebook user of the long-lived token", async () => {
    mocks.exchangeCode.mockResolvedValue("short")
    mocks.exchangeLongLived.mockResolvedValue({ accessToken: "long" })
    mocks.getUserId.mockResolvedValue("fb-user-1")

    const grant = await exchangeAdsGrant(CONFIG, "code", "https://cb")

    expect(mocks.getUserId).toHaveBeenCalledWith("long")
    expect(grant.facebookUserId).toBe("fb-user-1")
  })

  it("still succeeds with an unknown Facebook user when the /me lookup fails", async () => {
    mocks.exchangeCode.mockResolvedValue("short")
    mocks.exchangeLongLived.mockResolvedValue({ accessToken: "long" })
    mocks.getUserId.mockRejectedValue(network())

    const grant = await exchangeAdsGrant(CONFIG, "code", "https://cb")

    expect(grant.facebookUserId).toBeNull()
    expect(grant.auth).toMatchObject({ accessToken: "long" })
  })

  it("lets a failure of the code exchange through unchanged (the code may be unused)", async () => {
    const failure = network()
    mocks.exchangeCode.mockRejectedValue(failure)

    await expect(exchangeAdsGrant(CONFIG, "code", "https://cb")).rejects.toBe(
      failure,
    )
    expect(mocks.exchangeLongLived).not.toHaveBeenCalled()
  })

  it("marks a failure of the long-lived exchange as code-consumed, keeping its cause", async () => {
    const failure = network()
    mocks.exchangeCode.mockResolvedValue("short")
    mocks.exchangeLongLived.mockRejectedValue(failure)

    const error = await exchangeAdsGrant(CONFIG, "code", "https://cb").catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(AdsCodeConsumedError)
    expect((error as Error).cause).toBe(failure)
  })
})
