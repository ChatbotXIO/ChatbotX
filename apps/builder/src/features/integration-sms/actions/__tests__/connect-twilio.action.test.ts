// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type ActionArgs = {
  parsedInput: { accountSid: string; authToken: string; numberSids: string[] }
  bindArgsParsedInputs: [string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  connectTwilioSms: vi.fn(),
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
vi.mock("../../lib/connect-twilio-sms", () => ({
  connectTwilioSms: mocks.connectTwilioSms,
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
})

describe("connectTwilioSmsAction", () => {
  test("connect action calls connectTwilioSms with the session user", async () => {
    const results = [
      {
        numberSid: "PN1",
        phoneNumber: "+15550000001",
        status: "connected",
        inboxId: "9",
        reason: null,
      },
    ]
    mocks.connectTwilioSms.mockResolvedValue({ results })

    const out = await execute()

    expect(mocks.connectTwilioSms).toHaveBeenCalledWith({
      workspaceId: "w-1",
      user: { id: "user-1" },
      accountSid: "AC1",
      authToken: "secret-token",
      numberSids: ["PN1"],
    })
    expect(out).toEqual({ errorCode: null, results })
    expect(JSON.stringify(out)).not.toContain("secret-token")
  })

  test.each([
    ["TWILIO_AUTH_FAILED", 422],
    ["SMS_CONNECT_IN_PROGRESS", 409],
    ["channelHidden", 403],
  ])("returns the typed %s error as data", async (code, status) => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    mocks.connectTwilioSms.mockRejectedValue(
      new ChatbotXException("typed", code, status),
    )
    expect(await execute()).toEqual({ errorCode: code, results: [] })
  })

  test("rethrows an unexpected error", async () => {
    mocks.connectTwilioSms.mockRejectedValue(new Error("boom"))
    await expect(execute()).rejects.toThrow("boom")
  })
})
