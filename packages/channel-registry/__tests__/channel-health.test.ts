import type { InboxModel } from "@chatbotx.io/database/types"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getIntegrationFromContactInbox: vi.fn(),
  getMe: vi.fn(),
  getWebhookInfo: vi.fn(),
  debugToken: vi.fn(),
  pageInfo: vi.fn(),
  subscribedFields: vi.fn(),
  phoneDetail: vi.fn(),
  igFacebookAccount: vi.fn(),
  igFacebookMapError: vi.fn(),
}))

vi.mock("../src/registry", () => ({
  integrationService: {
    getIntegrationFromContactInbox: mocks.getIntegrationFromContactInbox,
  },
  isInstagramViaFacebook: (row: { type?: string }) => row.type === "facebook",
}))
vi.mock("@chatbotx.io/integration-telegram", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
  getWebhookInfo: mocks.getWebhookInfo,
}))
vi.mock("@chatbotx.io/integration-messenger/apis/page-health", () => ({
  getFacebookPageHealthInfo: mocks.pageInfo,
}))
vi.mock(
  "@chatbotx.io/integration-messenger/apis/page",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getPageSubscribedFields: mocks.subscribedFields,
  }),
)
vi.mock(
  "@chatbotx.io/integration-messenger/apis/auth",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    debugToken: mocks.debugToken,
  }),
)

vi.mock(
  "@chatbotx.io/integration-whatsapp/api/phone-number",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    findPhoneNumberDetail: mocks.phoneDetail,
  }),
)
vi.mock(
  "@chatbotx.io/integration-instagram-facebook/apis/account-health",
  () => ({
    getInstagramFacebookAccountHealthInfo: mocks.igFacebookAccount,
  }),
)
vi.mock(
  "@chatbotx.io/integration-instagram-facebook",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    mapToChannelError: mocks.igFacebookMapError,
  }),
)

const { createChannelHealthReader } = await import("../src/channel-health")

const OUR_ORIGIN = "https://broker.test"
const readChannelHealth = createChannelHealthReader({
  callbackOrigin: OUR_ORIGIN,
})

const inbox = (overrides: Partial<InboxModel> = {}): InboxModel =>
  ({
    id: "11",
    workspaceId: "1",
    name: "Old name",
    channel: "telegram",
    sourceId: "bot-1",
    status: "connected",
    disconnectReason: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  }) as InboxModel

const keys = (items: { key: string }[]) => items.map((entry) => entry.key)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("readChannelHealth", () => {
  test("a channel with no readable API shows its stored data only", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: {},
      lastPollError: "IMAP login failed",
      provider: "gmail",
    })

    const health = await readChannelHealth(inbox({ channel: "smtp" }))

    expect(health.source).toBe("database")
    expect(health.syncName).toBeNull()
    expect(health.items).toContainEqual({
      key: "lastPollError",
      status: "error",
      value: null,
      detail: "IMAP login failed",
    })
    expect(keys(health.items)).toEqual(
      expect.arrayContaining(["connection", "connectedAt", "provider"]),
    )
  })

  test("Telegram is read live: webhook state, recent delivery error, username to store", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      botId: "42",
      auth: { secretText: "token" },
      tokenRefreshError: "stale error",
    })
    mocks.getMe.mockResolvedValue({
      id: 42,
      first_name: "Bot",
      username: "my_bot",
    })
    mocks.getWebhookInfo.mockResolvedValue({
      url: `${OUR_ORIGIN}/integrations/telegram/webhook?botId=42`,
      has_custom_certificate: false,
      pending_update_count: 250,
      last_error_date: Math.floor(Date.now() / 1000) - 60,
      last_error_message: "Wrong response from the webhook: 502",
    })

    const health = await readChannelHealth(inbox())

    expect(health.source).toBe("live")
    expect(health.error).toBeNull()
    expect(health.syncName).toBe("my_bot")
    expect(health.account).toMatchObject({
      name: "my_bot",
      externalId: "42",
      profileUrl: "https://t.me/my_bot",
    })
    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    // The live token check replaces the stored refresh error.
    expect(byKey.get("token")).toMatchObject({ status: "ok", value: "valid" })
    expect(byKey.get("webhook")?.status).toBe("ok")
    expect(byKey.get("pendingUpdates")).toMatchObject({
      value: "250",
      status: "warning",
    })
    expect(byKey.get("webhookError")).toMatchObject({
      status: "error",
      detail: "Wrong response from the webhook: 502",
    })
  })

  test("a refused token keeps the stored rows and asks for a reconnect", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: { secretText: "token" },
    })
    mocks.getMe.mockRejectedValue(
      new ChannelError("Unauthorized", ChannelErrorCategory.AUTH_FAILED),
    )
    mocks.getWebhookInfo.mockResolvedValue({ url: "", pending_update_count: 0 })

    const health = await readChannelHealth(inbox())

    expect(health.error).toEqual({
      type: "authorization",
      message: "Unauthorized",
    })
    expect(health.syncName).toBeNull()
    expect(keys(health.items)).toContain("connection")
    // A refused token is reported as invalid; other API fields stay as "—".
    expect(health.items).toEqual(
      expect.arrayContaining([
        {
          key: "token",
          status: "error",
          value: "invalid",
          detail: "Unauthorized",
        },
        { key: "webhook", status: "unknown", value: null, detail: null },
        { key: "webhookUrl", status: null, value: null, detail: null },
      ]),
    )
  })

  test("a failed secondary read shows its rows as unread, the rest still live", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      pageId: "page-1",
      auth: {
        clientId: "app",
        clientSecret: "secret",
        tokens: { accessToken: "page-token" },
        metadata: { pageId: "page-1", pageName: "Old", version: "v23.0" },
      },
    })
    mocks.pageInfo.mockResolvedValue({ id: "page-1", name: "Page" })
    mocks.subscribedFields.mockRejectedValue(new Error("rate limited"))
    mocks.debugToken.mockRejectedValue(new Error("rate limited"))

    const health = await readChannelHealth(inbox({ channel: "messenger" }))

    expect(health.error).toBeNull()
    expect(health.syncName).toBe("Page")
    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    // The page read succeeded with the token, so it works.
    expect(byKey.get("token")).toMatchObject({ status: "ok", value: "valid" })
    expect(byKey.get("tokenExpiresAt")).toMatchObject({
      status: "unknown",
      value: null,
    })
    expect(byKey.get("webhook")).toMatchObject({
      status: "unknown",
      value: null,
    })
    expect(byKey.get("followers")).toMatchObject({ status: null, value: null })
  })

  test("Messenger: a never-expiring Page token, its webhook fields and the page name to store", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      pageId: "page-1",
      auth: {
        clientId: "app",
        clientSecret: "secret",
        tokens: { accessToken: "page-token" },
        metadata: { pageId: "page-1", pageName: "Old", version: "v23.0" },
      },
    })
    mocks.pageInfo.mockResolvedValue({
      id: "page-1",
      name: "New Page Name",
      link: "https://facebook.com/page-1",
      picture: { data: { url: "https://cdn.test/p.jpg" } },
      followers_count: 1200,
    })
    mocks.subscribedFields.mockResolvedValue([
      "messages",
      "messaging_postbacks",
    ])
    mocks.debugToken.mockResolvedValue({
      is_valid: true,
      expires_at: 0,
      scopes: ["pages_messaging"],
    })

    const health = await readChannelHealth(inbox({ channel: "messenger" }))

    expect(mocks.debugToken).toHaveBeenCalledWith({
      inputToken: "page-token",
      appAccessToken: "app|secret",
      version: "v23.0",
    })
    expect(mocks.subscribedFields).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "app" }),
    )
    expect(health.syncName).toBe("New Page Name")
    expect(health.account.avatarUrl).toBe("https://cdn.test/p.jpg")
    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    expect(byKey.get("tokenExpiresAt")).toMatchObject({
      value: "never",
      status: "ok",
    })
    expect(byKey.get("webhook")).toMatchObject({
      value: "messages, messaging_postbacks",
      status: "ok",
    })
    expect(byKey.get("followers")).toMatchObject({
      value: "1200",
      status: null,
    })
  })

  test("Messenger on an app saved without its secret: the callback URL is reported as not verifiable", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      pageId: "page-1",
      auth: {
        clientId: "own-app",
        clientSecret: "",
        tokens: { accessToken: "page-token" },
        metadata: { pageId: "page-1", pageName: "Page", version: "v23.0" },
      },
    })
    mocks.pageInfo.mockResolvedValue({ id: "page-1", name: "Page" })
    mocks.subscribedFields.mockResolvedValue(["messages"])

    const health = await readChannelHealth(inbox({ channel: "messenger" }))

    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    expect(byKey.get("webhook")).toMatchObject({ status: "ok" })
    expect(byKey.get("webhookUrl")).toMatchObject({
      status: "unknown",
      value: "notVerifiable",
    })
    expect(mocks.debugToken).not.toHaveBeenCalled()
  })

  test("a provider error never carries the request URL or a bot token", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: { secretText: "123456:ABCdefGHIjklMNOpqrSTUvwxYZ012345" },
    })
    mocks.getMe.mockRejectedValue(
      new ChannelError(
        "Request timed out: GET https://api.telegram.org/bot123456:ABCdefGHIjklMNOpqrSTUvwxYZ012345/getMe (token 123456:ABCdefGHIjklMNOpqrSTUvwxYZ012345)",
        ChannelErrorCategory.NETWORK_ERROR,
      ),
    )
    mocks.getWebhookInfo.mockResolvedValue({ url: "", pending_update_count: 0 })

    const health = await readChannelHealth(inbox())

    expect(health.error?.type).toBe("api")
    expect(health.error?.message).not.toContain("ABCdef")
    expect(health.error?.message).not.toContain("api.telegram.org")
  })

  test("Telegram keeps the bot and token when only the webhook read fails", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: { secretText: "token" },
    })
    mocks.getMe.mockResolvedValue({
      id: 42,
      first_name: "Bot",
      username: "my_bot",
    })
    mocks.getWebhookInfo.mockRejectedValue(new Error("timeout"))

    const health = await readChannelHealth(inbox())

    expect(health.error).toBeNull()
    expect(health.syncName).toBe("my_bot")
    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    expect(byKey.get("token")?.status).toBe("ok")
    expect(byKey.get("webhook")).toMatchObject({
      status: "unknown",
      value: null,
    })
    expect(byKey.get("pendingUpdates")).toMatchObject({
      status: "unknown",
      value: null,
    })
  })

  test("WhatsApp: a webhook pointing elsewhere is a problem; the name follows the connect rule", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: {
        tokens: { accessToken: "t" },
        metadata: {
          webhookUrl: "https://ours.test/hook",
          phoneNumber: { id: "p1" },
        },
      },
    })
    mocks.phoneDetail.mockResolvedValue({
      id: "p1",
      verified_name: "  ",
      display_phone_number: "+84 900 000 000",
      quality_rating: "YELLOW",
      webhook_configuration: { application: "https://elsewhere.test/hook" },
    })

    const health = await readChannelHealth(inbox({ channel: "whatsapp" }))

    const byKey = new Map(health.items.map((entry) => [entry.key, entry]))
    // Another service's URL is shown by origin only.
    expect(byKey.get("webhook")).toMatchObject({
      status: "error",
      value: "https://elsewhere.test",
    })
    expect(byKey.get("qualityRating")?.status).toBe("warning")
    expect(health.syncName).toBe("84900000000")
  })

  test("Instagram via Facebook maps its errors with its own integration", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      type: "facebook",
      igId: "ig-1",
      auth: { tokens: { accessToken: "t" }, metadata: { igId: "ig-1" } },
    })
    const raw = new Error("Graph 190")
    mocks.igFacebookAccount.mockRejectedValue(raw)
    mocks.igFacebookMapError.mockReturnValue(
      new ChannelError("Token expired", ChannelErrorCategory.AUTH_FAILED),
    )

    const health = await readChannelHealth(inbox({ channel: "instagram" }))

    expect(mocks.igFacebookMapError).toHaveBeenCalledWith(raw)
    expect(health.error).toEqual({
      type: "authorization",
      message: "Token expired",
    })
  })

  test("a stored provider error is redacted too", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: {},
      lastPollError:
        "timeout GET https://graph.instagram.com/me?access_token=SECRET123",
    })

    const health = await readChannelHealth(inbox({ channel: "smtp" }))

    const detail = health.items.find(
      (entry) => entry.key === "lastPollError",
    )?.detail
    expect(detail).toBe("timeout GET [url]")
  })

  test("a bare bot token outside a URL is redacted", async () => {
    const { redactProviderMessage } = await import(
      "../src/channel-health/items"
    )
    expect(
      redactProviderMessage(
        "failed for bot123456:ABCdefGHIjklMNOpqrSTUvwxYZ012345",
      ),
    ).toBe("failed for [redacted]")
  })

  test("a Telegram webhook pointing at another service or deployment is a problem", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      botId: "42",
      auth: { secretText: "token" },
    })
    mocks.getMe.mockResolvedValue({ id: 42, first_name: "Bot", username: "b" })
    mocks.getWebhookInfo.mockResolvedValue({
      url: "https://other-platform.test/telegram/42",
      has_custom_certificate: false,
      pending_update_count: 0,
    })

    const health = await readChannelHealth(inbox())

    const webhook = health.items.find((entry) => entry.key === "webhook")
    expect(webhook?.status).toBe("error")
    // Another service's URL is shown by origin only: its path may hold a secret.
    expect(
      health.items.find((entry) => entry.key === "webhookUrl")?.value,
    ).toBe("https://other-platform.test")

    // Same path and bot, but another deployment (staging) receives it.
    mocks.getWebhookInfo.mockResolvedValue({
      url: "https://staging.test/integrations/telegram/webhook?botId=42",
      has_custom_certificate: false,
      pending_update_count: 0,
    })
    const staging = await readChannelHealth(inbox())
    expect(staging.items.find((entry) => entry.key === "webhook")?.status).toBe(
      "error",
    )
  })

  test("a database failure is not mistaken for a channel without an API", async () => {
    mocks.getIntegrationFromContactInbox.mockRejectedValue(
      new Error("connection terminated"),
    )

    await expect(readChannelHealth(inbox())).rejects.toThrow(
      "connection terminated",
    )
  })

  test("WhatsApp: a foreign number callback stays hidden even when the WABA one is ours", async () => {
    mocks.getIntegrationFromContactInbox.mockResolvedValue({
      id: "5",
      inboxId: "11",
      auth: {
        tokens: { accessToken: "t" },
        metadata: {
          webhookUrl: "https://ours.test/hook",
          phoneNumber: { id: "p1" },
        },
      },
    })
    mocks.phoneDetail.mockResolvedValue({
      id: "p1",
      verified_name: "Shop",
      webhook_configuration: {
        application: "https://elsewhere.test/hook?secret=abc",
        waba_application: "https://ours.test/hook",
      },
    })

    const health = await readChannelHealth(inbox({ channel: "whatsapp" }))

    expect(health.items.find((entry) => entry.key === "webhook")).toMatchObject(
      { status: "ok", value: "https://elsewhere.test" },
    )
  })
})
