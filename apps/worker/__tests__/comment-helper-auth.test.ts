import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findSendSettings: vi.fn(),
  pickForSend: vi.fn(),
  reportFailure: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  // The real classifier (a pure module): the switching rules are what is tested.
  const { classifyHelperFailure } = await import(
    "@chatbotx.io/business/facebook-page-helper-account/classify"
  )
  return {
    NO_USABLE_HELPER_ACCOUNT_CODE: "noUsableHelperAccount",
    classifyHelperFailure,
    facebookPageHelperAccountService: {
      findSendSettings: mocks.findSendSettings,
      pickForSend: mocks.pickForSend,
      reportFailure: mocks.reportFailure,
    },
  }
})
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { runWithCommentHelper } = await import(
  "../src/chat/utils/comment-helper-auth"
)

const MAIN_TOKEN = "main-page-token"
const ctx = {
  auth: {
    tokens: { accessToken: MAIN_TOKEN },
    metadata: { pageId: "p1" },
  },
}
type Ctx = typeof ctx

const tokenOf = (sendCtx: Ctx) => sendCtx.auth.tokens.accessToken

const settings = (overrides: Record<string, boolean> = {}) => ({
  commentHelperEnabled: true,
  commentHelperForInboxReplies: false,
  commentHelperFallbackToMainToken: false,
  ...overrides,
})

const run = (
  send: (sendCtx: Ctx) => Promise<string>,
  options: { channel?: string; source?: "automation" | "manual" } = {},
) =>
  runWithCommentHelper({
    workspaceId: "w1",
    inboxId: "i1",
    channel: options.channel ?? "messenger",
    source: options.source ?? "automation",
    ctx,
    send,
  })

const helper = (id: string) => ({
  id,
  facebookUserId: `fb-${id}`,
  accessToken: `token-${id}`,
})

describe("runWithCommentHelper", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("keeps the page token on a non-Messenger channel without reading settings", async () => {
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send, { channel: "instagram" })).resolves.toBe(MAIN_TOKEN)
    expect(mocks.findSendSettings).not.toHaveBeenCalled()
  })

  test("keeps the page token when helpers are off", async () => {
    mocks.findSendSettings.mockResolvedValue(
      settings({ commentHelperEnabled: false }),
    )
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send)).resolves.toBe(MAIN_TOKEN)
    expect(mocks.pickForSend).not.toHaveBeenCalled()
  })

  test("an Inbox reply keeps the page token unless Inbox replies are on", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send, { source: "manual" })).resolves.toBe(MAIN_TOKEN)

    mocks.findSendSettings.mockResolvedValue(
      settings({ commentHelperForInboxReplies: true }),
    )
    mocks.pickForSend.mockResolvedValueOnce(helper("a"))
    await expect(run(send, { source: "manual" })).resolves.toBe("token-a")
  })

  test("an automation reply goes out with the picked helper's token", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockResolvedValueOnce(helper("a"))
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send)).resolves.toBe("token-a")
    expect(send).toHaveBeenCalledTimes(1)
    // The page metadata is kept; only the token changes.
    expect(send.mock.calls[0]?.[0].auth.metadata).toEqual({ pageId: "p1" })
  })

  test("a refused helper is retired and the next one is tried", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend
      .mockResolvedValueOnce(helper("a"))
      .mockResolvedValueOnce(helper("b"))
    const send = vi.fn((sendCtx: Ctx) =>
      tokenOf(sendCtx) === "token-a"
        ? Promise.reject(
            new ChannelError("expired", ChannelErrorCategory.AUTH_FAILED, {
              code: 190,
            }),
          )
        : Promise.resolve(tokenOf(sendCtx)),
    )
    await expect(run(send)).resolves.toBe("token-b")
    expect(mocks.reportFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", status: "revoked" }),
    )
    expect(mocks.pickForSend).toHaveBeenLastCalledWith({
      inboxId: "i1",
      excludeIds: ["a"],
    })
  })

  test("a rate-limited helper rests", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend
      .mockResolvedValueOnce(helper("a"))
      .mockResolvedValueOnce(null)
    const send = vi.fn(() =>
      Promise.reject(
        new ChannelError("slow down", ChannelErrorCategory.RATE_LIMITED, {
          code: 17,
        }),
      ),
    )
    await expect(run(send)).rejects.toMatchObject({
      code: "noUsableHelperAccount",
    })
    expect(mocks.reportFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a", status: "cooling" }),
    )
  })

  test("a failure about the request is rethrown without switching helpers", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockResolvedValueOnce(helper("a"))
    const networkError = new ChannelError(
      "timeout",
      ChannelErrorCategory.NETWORK_ERROR,
    )
    const send = vi.fn(() => Promise.reject(networkError))
    await expect(run(send)).rejects.toBe(networkError)
    expect(send).toHaveBeenCalledTimes(1)
    expect(mocks.reportFailure).not.toHaveBeenCalled()
  })

  test("with no usable helper and no fallback, nothing is sent", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockResolvedValue(null)
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send)).rejects.toMatchObject({
      code: "noUsableHelperAccount",
    })
    expect(send).not.toHaveBeenCalled()
  })

  test("with no usable helper and the fallback on, the page token is used", async () => {
    mocks.findSendSettings.mockResolvedValue(
      settings({ commentHelperFallbackToMainToken: true }),
    )
    mocks.pickForSend.mockResolvedValue(null)
    const send = vi.fn(async (sendCtx: Ctx) => tokenOf(sendCtx))
    await expect(run(send)).resolves.toBe(MAIN_TOKEN)
  })

  test("an invalid-parameter OAuthException keeps the helper and is rethrown", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockResolvedValueOnce(helper("a"))
    // The Messenger mapper files code 100 OAuthException under AUTH_FAILED.
    const badRequest = new ChannelError(
      "Invalid parameter",
      ChannelErrorCategory.AUTH_FAILED,
      { code: 100, type: "OAuthException" },
    )
    const send = vi.fn(() => Promise.reject(badRequest))
    await expect(run(send)).rejects.toBe(badRequest)
    expect(send).toHaveBeenCalledTimes(1)
    expect(mocks.reportFailure).not.toHaveBeenCalled()
  })

  test("a page-wide rate limit is not the helper's fault", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockResolvedValueOnce(helper("a"))
    const pageLimit = new ChannelError(
      "page limit",
      ChannelErrorCategory.RATE_LIMITED,
      { code: 32 },
    )
    const send = vi.fn(() => Promise.reject(pageLimit))
    await expect(run(send)).rejects.toBe(pageLimit)
    expect(mocks.reportFailure).not.toHaveBeenCalled()
  })

  test("stops after three refused helpers", async () => {
    mocks.findSendSettings.mockResolvedValue(settings())
    mocks.pickForSend.mockImplementation(
      ({ excludeIds }: { excludeIds: string[] }) =>
        Promise.resolve(helper(`h${excludeIds.length}`)),
    )
    const send = vi.fn(() =>
      Promise.reject(
        new ChannelError("no role", ChannelErrorCategory.PERMISSION_DENIED, {
          code: 10,
        }),
      ),
    )
    await expect(run(send)).rejects.toMatchObject({
      code: "noUsableHelperAccount",
    })
    expect(send).toHaveBeenCalledTimes(3)
  })
})
