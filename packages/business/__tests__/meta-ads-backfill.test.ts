import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listFb: vi.fn(),
  setFb: vi.fn(),
  listMsg: vi.fn(),
  setMsg: vi.fn(),
  markFb: vi.fn(),
  markMsg: vi.fn(),
  listMm: vi.fn(),
  setMm: vi.fn(),
  markMm: vi.fn(),
  decryptObject: vi.fn(),
  getAppScopedUserId: vi.fn(),
}))

class FakeGraphException extends Error {
  code: number
  constructor(code: number) {
    super("graph")
    this.code = code
  }
}

const byTable =
  (calls: {
    integrationFacebookAds: ReturnType<typeof vi.fn>
    messagingAdsConnection: ReturnType<typeof vi.fn>
    facebookMarketingMessagesAuth: ReturnType<typeof vi.fn>
  }) =>
  (table: keyof typeof calls, input: unknown) =>
    calls[table](input)

vi.mock("@chatbotx.io/database/repositories", () => ({
  metaAdsGrantRepository: {
    listMissingFacebookUserId: byTable({
      integrationFacebookAds: mocks.listFb,
      messagingAdsConnection: mocks.listMsg,
      facebookMarketingMessagesAuth: mocks.listMm,
    }),
    setFacebookUserIdIfUnchanged: byTable({
      integrationFacebookAds: mocks.setFb,
      messagingAdsConnection: mocks.setMsg,
      facebookMarketingMessagesAuth: mocks.setMm,
    }),
    markInvalidIfUnchanged: mocks.markMm,
  },
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  messagingAdChannelTypes: { parse: (value: unknown) => value },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  encryptUtils: { decryptObject: mocks.decryptObject },
}))
vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  facebookAdsAuthSchema: {},
  GRAPH_ERROR_CODE_INVALID_TOKEN: 190,
  getGraphErrorCode: (error: unknown) =>
    error instanceof FakeGraphException ? error.code : undefined,
  getAppScopedUserId: mocks.getAppScopedUserId,
}))
vi.mock("../src/integration-facebook-ads", () => ({
  integrationFacebookAdsService: { markInvalidIfUnchanged: mocks.markFb },
}))
vi.mock("../src/messaging-ads-connection", () => ({
  messagingAdsConnectionService: { markInvalidIfUnchanged: mocks.markMsg },
}))
vi.mock("../src/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { backfillMetaAdsFacebookUserIds } = await import(
  "../src/meta-ads-grant/backfill"
)

const fbRow = (id: string) => ({
  id,
  workspaceId: "ws-1",
  auth: { blob: id },
})
const msgRow = (id: string) => ({
  ...fbRow(id),
  channel: "messenger",
  integrationWhatsappId: null,
  integrationMessengerId: "im-1",
  integrationInstagramId: null,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listFb.mockResolvedValue([])
  mocks.listMsg.mockResolvedValue([])
  mocks.listMm.mockResolvedValue([])
  mocks.setMm.mockResolvedValue(true)
  mocks.setFb.mockResolvedValue(true)
  mocks.setMsg.mockResolvedValue(true)
  mocks.decryptObject.mockResolvedValue({ accessToken: "tok" })
  mocks.getAppScopedUserId.mockResolvedValue("fb-user")
})

describe("backfillMetaAdsFacebookUserIds", () => {
  test("fills rows of both tables", async () => {
    mocks.listFb.mockResolvedValueOnce([fbRow("1")])
    mocks.listMsg.mockResolvedValueOnce([msgRow("2")])

    const summary = await backfillMetaAdsFacebookUserIds()

    expect(summary).toEqual({
      scanned: 2,
      filled: 2,
      invalidated: 0,
      skipped: 0,
    })
    expect(mocks.setFb).toHaveBeenCalledWith({
      id: "1",
      facebookUserId: "fb-user",
      authSnapshot: { blob: "1" },
    })
    expect(mocks.setMsg).toHaveBeenCalledWith({
      id: "2",
      facebookUserId: "fb-user",
      authSnapshot: { blob: "2" },
    })
  })

  test("fills Marketing Messages grants, compare-and-set on the auth it read", async () => {
    mocks.listMm.mockResolvedValueOnce([fbRow("3")])

    const summary = await backfillMetaAdsFacebookUserIds()

    expect(summary.filled).toBe(1)
    expect(mocks.setMm).toHaveBeenCalledWith({
      id: "3",
      facebookUserId: "fb-user",
      authSnapshot: { blob: "3" },
    })
  })

  test("a 190 on a Marketing Messages grant flags it invalid only if unchanged", async () => {
    mocks.listMm.mockResolvedValueOnce([fbRow("3")])
    mocks.getAppScopedUserId.mockRejectedValue(new FakeGraphException(190))

    const summary = await backfillMetaAdsFacebookUserIds()

    expect(summary.invalidated).toBe(1)
    expect(mocks.markMm).toHaveBeenCalledWith("facebookMarketingMessagesAuth", {
      id: "3",
      workspaceId: "ws-1",
      authSnapshot: { blob: "3" },
    })
    expect(mocks.setMm).not.toHaveBeenCalled()
  })

  test("a row re-granted mid-backfill (compare-and-set lost) is not overwritten", async () => {
    mocks.listFb.mockResolvedValueOnce([fbRow("1")])
    mocks.setFb.mockResolvedValue(false)

    await backfillMetaAdsFacebookUserIds()

    expect(mocks.setFb).toHaveBeenCalledWith(
      expect.objectContaining({ authSnapshot: { blob: "1" } }),
    )
  })

  test("pages by keyset until a short page", async () => {
    mocks.listFb
      .mockResolvedValueOnce([fbRow("1"), fbRow("2")])
      .mockResolvedValueOnce([fbRow("3")])

    const summary = await backfillMetaAdsFacebookUserIds({ pageSize: 2 })

    expect(summary.scanned).toBe(3)
    expect(mocks.listFb).toHaveBeenNthCalledWith(2, {
      afterId: "2",
      limit: 2,
    })
  })

  test("a 190 flags the row invalid and leaves the user unset", async () => {
    mocks.listFb.mockResolvedValueOnce([fbRow("1")])
    mocks.getAppScopedUserId.mockRejectedValue(new FakeGraphException(190))

    const summary = await backfillMetaAdsFacebookUserIds()

    expect(summary.invalidated).toBe(1)
    expect(mocks.markFb).toHaveBeenCalledWith({
      id: "1",
      workspaceId: "ws-1",
      authSnapshot: { blob: "1" },
    })
    expect(mocks.setFb).not.toHaveBeenCalled()
  })

  test("a transient failure or unreadable auth leaves the row unknown", async () => {
    mocks.listFb.mockResolvedValueOnce([fbRow("1"), fbRow("2")])
    mocks.decryptObject
      .mockResolvedValueOnce({ accessToken: "tok" })
      .mockRejectedValueOnce(new Error("bad tag"))
    mocks.getAppScopedUserId.mockRejectedValue(new FakeGraphException(2))

    const summary = await backfillMetaAdsFacebookUserIds()

    expect(summary).toMatchObject({ filled: 0, invalidated: 0, skipped: 2 })
    expect(mocks.markFb).not.toHaveBeenCalled()
    expect(mocks.setFb).not.toHaveBeenCalled()
  })
})
