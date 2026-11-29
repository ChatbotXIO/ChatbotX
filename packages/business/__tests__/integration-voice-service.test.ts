// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockCreateInbox,
  mockFindFirst,
  mockFindByProviderSourceId,
  mockTransaction,
  mockUpsertConnectionRow,
  mockEncryptText,
  mockDecryptText,
  mockDisconnectInbox,
} = vi.hoisted(() => ({
  mockDisconnectInbox: vi.fn(),
  mockCreateInbox: vi.fn(),
  mockFindFirst: vi.fn(),
  mockFindByProviderSourceId: vi.fn(async () => undefined),
  mockTransaction: vi.fn(),
  mockUpsertConnectionRow: vi.fn(async () => ({ id: "conn-1" })),
  mockEncryptText: vi.fn(),
  mockDecryptText: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { integrationVoiceModel: { findFirst: mockFindFirst } },
    transaction: mockTransaction,
  },
  and: vi.fn(),
  eq: vi.fn(),
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  integrationTypes: { enum: { voice: "voice" } },
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  integrationVoiceModel: { id: "id" },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: { findByProviderSourceId: mockFindByProviderSourceId },
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { encryptText: mockEncryptText, decryptText: mockDecryptText },
}))
vi.mock("../src/connection", () => ({
  CONNECTION_STORE_BINDINGS: { voice: {} },
  upsertConnectionRow: mockUpsertConnectionRow,
  withQuotaCompensation: async (
    _input: unknown,
    operation: () => Promise<unknown>,
  ) => await operation(),
}))
vi.mock("../src/connection/state-service", () => ({
  connectionStateService: { disconnectInbox: mockDisconnectInbox },
}))
vi.mock("../src/inbox/service", () => ({
  inboxService: { create: mockCreateInbox },
}))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { voiceIntegrationService } = await import(
  "../src/integration-voice/service"
)

const previousVoiceConfig = {
  voiceUrl: null,
  voiceMethod: null,
  statusCallback: null,
  statusCallbackMethod: null,
  voiceApplicationSid: null,
}
const numbers = [
  {
    sid: "PN1",
    phoneNumber: "+15550000001",
    friendlyName: "One",
    previousVoiceConfig,
  },
  {
    sid: "PN2",
    phoneNumber: "+15550000002",
    friendlyName: "Two",
    previousVoiceConfig,
  },
]

describe("voiceIntegrationService", () => {
  let inboxCounter = 0
  beforeEach(() => {
    vi.clearAllMocks()
    inboxCounter = 0
    mockEncryptText.mockImplementation(async (text: string) => ({
      v: 1,
      iv: "iv",
      tag: "tag",
      text: Buffer.from(text).toString("hex"),
    }))
    mockDecryptText.mockImplementation(async (data: { text: string }) =>
      Buffer.from(data.text, "hex").toString(),
    )
    mockCreateInbox.mockImplementation(() => {
      inboxCounter += 1
      return Promise.resolve({
        inbox: { id: `inbox-${inboxCounter}` },
        wasCreated: true,
      })
    })
    mockFindFirst.mockResolvedValue(undefined)
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          delete: vi.fn(() => ({ where: vi.fn() })),
          query: {
            integrationVoiceModel: {
              findFirst: vi.fn(async () => ({ id: "integration-1" })),
            },
          },
        }),
    )
  })

  test("connects two numbers as two voice inboxes with an encrypted token", async () => {
    const onNumberConnected = vi.fn(async () => undefined)
    const results = await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      numbers,
      onNumberConnected,
    })

    expect(results).toEqual([
      { phoneNumber: "+15550000001", status: "connected", inboxId: "inbox-1" },
      { phoneNumber: "+15550000002", status: "connected", inboxId: "inbox-2" },
    ])
    expect(mockCreateInbox).toHaveBeenCalledTimes(2)
    for (const call of mockCreateInbox.mock.calls) {
      expect(call[0].data.channel).toBe("voice")
    }
    const stored = mockUpsertConnectionRow.mock.calls[0][0].auth
    expect(stored.authTokenEncrypted).not.toBe("secret-token")
    expect(stored.authTokenEncrypted).not.toContain("secret-token")
    expect(onNumberConnected).toHaveBeenCalledWith({
      integrationId: "integration-1",
      inboxId: "inbox-1",
      numberSid: "PN1",
      reconnect: false,
    })
  })

  test("stores the webhook base Twilio was configured with in auth", async () => {
    await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      webhookBaseUrl: "https://hooks.test",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(),
    })
    expect(mockUpsertConnectionRow.mock.calls[0][0].auth).toMatchObject({
      accountSid: "AC1",
      webhookBaseUrl: "https://hooks.test",
    })
  })

  test("configures the provider number only after the transaction commits", async () => {
    const order: string[] = []
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) => {
        const result = await callback({
          delete: vi.fn(() => ({ where: vi.fn() })),
          query: {
            integrationVoiceModel: {
              findFirst: vi.fn(async () => ({ id: "integration-1" })),
            },
          },
        })
        order.push("commit")
        return result
      },
    )
    await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(() => {
        order.push("configure")
        return Promise.resolve()
      }),
    })
    expect(order).toEqual(["commit", "configure"])
  })

  test("rolls a new number back when configuring it fails", async () => {
    const results = await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(() => Promise.reject(new Error("twilio 503"))),
    })
    expect(results).toEqual([
      { phoneNumber: "+15550000001", status: "failed", error: "twilio 503" },
    ])
    expect(mockDisconnectInbox).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: "inbox-1", workspaceId: "ws-1" }),
    )
  })

  test("reconnecting a number this workspace holds saves the new credentials and keeps the restore config", async () => {
    mockFindFirst.mockResolvedValueOnce({
      id: "integration-9",
      workspaceId: "ws-1",
      inboxId: "inbox-9",
      name: "Main line",
    })
    mockFindByProviderSourceId.mockResolvedValueOnce({ id: "conn-9" } as never)
    const onNumberConnected = vi.fn(async () => undefined)
    const results = await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "rotated-token",
      numbers: [numbers[0]],
      onNumberConnected,
    })
    expect(results).toEqual([
      { phoneNumber: "+15550000001", status: "connected", inboxId: "inbox-9" },
    ])
    expect(mockCreateInbox).not.toHaveBeenCalled()
    const upsert = mockUpsertConnectionRow.mock.calls[0][0]
    expect(upsert).toMatchObject({
      inboxId: "inbox-9",
      existing: { id: "conn-9" },
    })
    expect(upsert.extraConfig).not.toHaveProperty("previousVoiceConfig")
    expect(
      Buffer.from(
        JSON.parse(upsert.auth.authTokenEncrypted).text,
        "hex",
      ).toString(),
    ).toBe("rotated-token")
    expect(onNumberConnected).toHaveBeenCalledWith({
      integrationId: "integration-9",
      inboxId: "inbox-9",
      numberSid: "PN1",
      reconnect: true,
    })
  })

  test("a failed reconnect keeps the existing inbox", async () => {
    mockFindFirst.mockResolvedValueOnce({
      id: "integration-9",
      workspaceId: "ws-1",
      inboxId: "inbox-9",
      name: "Main line",
    })
    const results = await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "rotated-token",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(() => Promise.reject(new Error("twilio 503"))),
    })
    expect(results[0].status).toBe("failed")
    expect(mockDisconnectInbox).not.toHaveBeenCalled()
  })

  test("reports a number another workspace holds as duplicated", async () => {
    mockFindFirst.mockResolvedValueOnce({ id: "existing", workspaceId: "ws-2" })
    const results = await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(),
    })
    expect(results).toEqual([
      { phoneNumber: "+15550000001", status: "duplicated" },
    ])
    expect(mockCreateInbox).not.toHaveBeenCalled()
  })

  test("decryptTwilioAuthToken round-trips the stored token", async () => {
    await voiceIntegrationService.connectTwilioNumbers({
      workspaceId: "ws-1",
      ownerId: "owner-1",
      createdBy: "user-1",
      accountSid: "AC1",
      authToken: "secret-token",
      numbers: [numbers[0]],
      onNumberConnected: vi.fn(),
    })
    const auth = mockUpsertConnectionRow.mock.calls[0][0].auth
    const token = await voiceIntegrationService.decryptTwilioAuthToken({
      id: "i",
      auth,
    } as never)
    expect(token).toBe("secret-token")
  })
})
