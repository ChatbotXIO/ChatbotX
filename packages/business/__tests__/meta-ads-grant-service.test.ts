import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  isHeld: vi.fn(),
  decryptObject: vi.fn(),
  revokePermission: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

class FakeGraphException extends Error {
  code: number
  constructor(code: number) {
    super("graph")
    this.code = code
  }
}

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaAdsGrantRepository: { isAdsGrantHeldElsewhere: mocks.isHeld },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: { decryptObject: mocks.decryptObject },
}))
vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  facebookAdsAuthSchema: {},
  FACEBOOK_ADS_REVOCABLE_PERMISSIONS: ["ads_management", "ads_read"],
  GRAPH_ERROR_CODE_INVALID_TOKEN: 190,
  FacebookAdsException: FakeGraphException,
  getGraphErrorCode: (error: unknown) =>
    error instanceof FakeGraphException ? error.code : undefined,
  revokePermission: mocks.revokePermission,
}))
vi.mock("../src/logger", () => ({
  logger: { info: mocks.info, warn: mocks.warn, error: mocks.error },
}))

const { metaAdsGrantService } = await import("../src/meta-ads-grant/service")

const exclude = {
  table: "messagingAdsConnection",
  id: "conn-1",
  workspaceId: "ws-1",
} as const
const input = { facebookUserId: "fb-1", auth: { blob: 1 }, exclude }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.isHeld.mockResolvedValue(false)
  mocks.decryptObject.mockResolvedValue({ accessToken: "tok" })
  mocks.revokePermission.mockResolvedValue(undefined)
})

describe("metaAdsGrantService.releaseAdsPermissionsIfUnused", () => {
  test("an unknown Facebook user revokes nothing and does not query", async () => {
    await metaAdsGrantService.releaseAdsPermissionsIfUnused({
      ...input,
      facebookUserId: null,
    })

    expect(mocks.isHeld).not.toHaveBeenCalled()
    expect(mocks.decryptObject).not.toHaveBeenCalled()
    expect(mocks.revokePermission).not.toHaveBeenCalled()
  })

  test("a grant held elsewhere revokes nothing", async () => {
    mocks.isHeld.mockResolvedValue(true)

    await metaAdsGrantService.releaseAdsPermissionsIfUnused(input)

    expect(mocks.isHeld).toHaveBeenCalledWith({
      facebookUserId: "fb-1",
      exclude,
    })
    expect(mocks.revokePermission).not.toHaveBeenCalled()
  })

  test("revokes ads_management then ads_read, never anything else", async () => {
    await metaAdsGrantService.releaseAdsPermissionsIfUnused(input)

    expect(mocks.revokePermission.mock.calls).toEqual([
      ["tok", "ads_management"],
      ["tok", "ads_read"],
    ])
  })

  test("stops at an invalid token (190) without logging a failure", async () => {
    mocks.revokePermission.mockRejectedValueOnce(new FakeGraphException(190))

    await metaAdsGrantService.releaseAdsPermissionsIfUnused(input)

    expect(mocks.revokePermission).toHaveBeenCalledTimes(1)
    expect(mocks.warn).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test("a Graph rejection is a warning and the next permission is still tried", async () => {
    mocks.revokePermission.mockRejectedValueOnce(new FakeGraphException(100))

    await expect(
      metaAdsGrantService.releaseAdsPermissionsIfUnused(input),
    ).resolves.toBeUndefined()

    expect(mocks.revokePermission).toHaveBeenCalledTimes(2)
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(FakeGraphException) }),
      expect.any(String),
    )
  })

  test("an unexpected failure is logged as an error and never thrown", async () => {
    mocks.revokePermission.mockRejectedValue(new TypeError("boom"))

    await expect(
      metaAdsGrantService.releaseAdsPermissionsIfUnused(input),
    ).resolves.toBeUndefined()

    expect(mocks.error).toHaveBeenCalled()
  })

  test("an unreadable auth never throws and revokes nothing", async () => {
    mocks.decryptObject.mockRejectedValue(new Error("bad auth tag"))

    await expect(
      metaAdsGrantService.releaseAdsPermissionsIfUnused(input),
    ).resolves.toBeUndefined()

    expect(mocks.revokePermission).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalled()
  })

  test("a failing holder lookup never throws and revokes nothing", async () => {
    mocks.isHeld.mockRejectedValue(new Error("db down"))

    await expect(
      metaAdsGrantService.releaseAdsPermissionsIfUnused(input),
    ).resolves.toBeUndefined()

    expect(mocks.revokePermission).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalled()
  })
})
