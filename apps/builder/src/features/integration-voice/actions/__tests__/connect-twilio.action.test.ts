// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type ActionArgs = {
  parsedInput: { accountSid: string; authToken: string; numberSids: string[] }
  bindArgsParsedInputs: [string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  listTwilioIncomingNumbers: vi.fn(),
  configureTwilioNumber: vi.fn(async () => undefined),
  connectTwilioNumbers: vi.fn(),
  recordAuthorization: vi.fn(async () => undefined),
  resolveConnectOwnerId: vi.fn(async () => "owner-1"),
  auditRecord: vi.fn(async () => undefined),
  handler: undefined as ((args: ActionArgs) => Promise<unknown>) | undefined,
}))

vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => chain,
    inputSchema: () => chain,
    action: (handler: (args: ActionArgs) => Promise<unknown>) => {
      mocks.handler = handler
      return handler
    },
  }
  return { workspaceActionClient: chain }
})
vi.mock("@chatbotx.io/integration-voice", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listTwilioIncomingNumbers: mocks.listTwilioIncomingNumbers,
  configureTwilioNumber: mocks.configureTwilioNumber,
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  voiceIntegrationService: {
    connectTwilioNumbers: mocks.connectTwilioNumbers,
    listByWorkspace: vi.fn(async () => []),
  },
  userService: { recordConnectionAuthorization: mocks.recordAuthorization },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  auditService: { record: mocks.auditRecord },
}))
vi.mock("@/features/channel-connect/lib/resolve-connect-owner", () => ({
  resolveConnectOwnerId: mocks.resolveConnectOwnerId,
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(async () => undefined),
}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock("@/lib/oauth-broker", () => ({
  buildBrokerCallbackUrl: (path: string) => `https://broker.example${path}`,
}))

await import("../connect-twilio.action")

const execute = () =>
  (mocks.handler as (args: ActionArgs) => Promise<unknown>)({
    parsedInput: {
      accountSid: "AC1",
      authToken: "secret-token",
      numberSids: ["PN1"],
    },
    bindArgsParsedInputs: ["w-1"],
    ctx: { user: { id: "user-1" } },
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.order.length = 0
  mocks.listTwilioIncomingNumbers.mockResolvedValue([
    {
      sid: "PN1",
      phoneNumber: "+15550000001",
      friendlyName: "Main",
      voiceCapable: true,
      voiceUrl: null,
      voiceMethod: null,
      statusCallback: null,
      statusCallbackMethod: null,
      voiceApplicationSid: null,
      trunkSid: null,
    },
  ])
  mocks.recordAuthorization.mockImplementation(() => {
    mocks.order.push("record")
    return Promise.resolve(undefined)
  })
  mocks.connectTwilioNumbers.mockImplementation(() => {
    mocks.order.push("connect")
    return Promise.resolve([
      { phoneNumber: "+15550000001", status: "connected", inboxId: "9" },
    ])
  })
})

describe("connectTwilioAction", () => {
  test("records the validated credentials once, before the numbers are stored", async () => {
    await execute()

    expect(mocks.resolveConnectOwnerId).toHaveBeenCalledWith({
      workspaceId: "w-1",
      user: { id: "user-1" },
    })
    expect(mocks.recordAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        provider: "voice",
        phase: "credentialsValidated",
        workspaceId: "w-1",
      }),
    )
    expect(mocks.order).toEqual(["record", "connect"])
    expect(mocks.connectTwilioNumbers).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: "user-1", ownerId: "owner-1" }),
    )
  })

  test("audits each connected number", async () => {
    await execute()
    expect(mocks.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: "connect", workspaceId: "w-1" }),
    )
  })

  test("returns the per-number results without the Auth Token", async () => {
    const out = await execute()
    expect(out).toEqual({
      errorCode: null,
      results: [
        {
          numberSid: "PN1",
          phoneNumber: "+15550000001",
          status: "connected",
          inboxId: "9",
          reason: null,
        },
      ],
    })
    expect(JSON.stringify(out)).not.toContain("secret-token")
  })

  test("returns TWILIO_AUTH_FAILED for rejected credentials", async () => {
    const { TwilioAuthError } = await import("@chatbotx.io/integration-voice")
    mocks.listTwilioIncomingNumbers.mockRejectedValue(new TwilioAuthError())
    expect(await execute()).toEqual({
      errorCode: "TWILIO_AUTH_FAILED",
      results: [],
    })
    expect(mocks.recordAuthorization).not.toHaveBeenCalled()
  })
})
