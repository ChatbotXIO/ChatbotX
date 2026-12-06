// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type ActionArgs = {
  parsedInput: { phoneNumbers: string[] }
  bindArgsParsedInputs: [string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  connectAudioCodes: vi.fn(),
  chainCalls: [] as string[],
  handler: undefined as ((args: ActionArgs) => Promise<unknown>) | undefined,
}))

vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => {
      mocks.chainCalls.push("bindArgsSchemas")
      return chain
    },
    inputSchema: () => {
      mocks.chainCalls.push("inputSchema")
      return chain
    },
    action: (handler: (args: ActionArgs) => Promise<unknown>) => {
      mocks.chainCalls.push("action")
      mocks.handler = handler
      return handler
    },
  }
  return { workspaceActionClient: chain }
})
vi.mock("../../lib/connect-audiocodes", () => ({
  connectAudioCodes: mocks.connectAudioCodes,
}))

await import("../connect-audiocodes.action")
const chainCallsAtImport = [...mocks.chainCalls]

const execute = () =>
  (mocks.handler as (args: ActionArgs) => Promise<unknown>)({
    parsedInput: { phoneNumbers: ["+15550000001"] },
    bindArgsParsedInputs: ["w-1"],
    ctx: { user: { id: "user-1" } },
  })

beforeEach(() => {
  mocks.connectAudioCodes.mockReset()
})

describe("connectAudioCodesAction", () => {
  test("connect action calls connectAudioCodes with the session user", async () => {
    const payload = {
      results: [
        {
          phoneNumber: "+15550000001",
          status: "connected",
          inboxId: "9",
          reason: null,
        },
      ],
      endpoint: {
        botUrl: "https://x/y",
        tokenPrefix: "cbx_voice_ab",
        token: "t",
      },
    }
    mocks.connectAudioCodes.mockResolvedValue(payload)

    expect(await execute()).toEqual(payload)
    expect(mocks.connectAudioCodes).toHaveBeenCalledWith({
      workspaceId: "w-1",
      user: { id: "user-1" },
      phoneNumbers: ["+15550000001"],
    })
  })

  test("is built on workspaceActionClient with the workspace id bound", () => {
    // Membership refusal is enforced by `workspaceActionClient`'s middleware
    // (src/lib/safe-action.ts); no unit test covers it. This only pins that
    // the action is built from that client, binding the workspace id first.
    expect(chainCallsAtImport).toEqual([
      "bindArgsSchemas",
      "inputSchema",
      "action",
    ])
  })
})
