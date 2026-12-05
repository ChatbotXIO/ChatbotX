// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type ActionArgs = {
  bindArgsParsedInputs: [string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  regenerateAudioCodesToken: vi.fn(),
  chainCalls: [] as string[],
  handler: undefined as ((args: ActionArgs) => Promise<unknown>) | undefined,
}))

vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => {
      mocks.chainCalls.push("bindArgsSchemas")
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
  regenerateAudioCodesToken: mocks.regenerateAudioCodesToken,
}))

await import("../regenerate-audiocodes-token.action")
const chainCallsAtImport = [...mocks.chainCalls]

beforeEach(() => {
  mocks.regenerateAudioCodesToken.mockReset()
})

describe("regenerateAudioCodesTokenAction", () => {
  test("regenerate action returns the new token", async () => {
    const endpoint = {
      botUrl: "https://x/y",
      tokenPrefix: "cbx_voice_cd",
      token: "cbx_voice_new",
    }
    mocks.regenerateAudioCodesToken.mockResolvedValue(endpoint)

    const out = await (mocks.handler as (args: ActionArgs) => Promise<unknown>)(
      { bindArgsParsedInputs: ["w-1"], ctx: { user: { id: "user-1" } } },
    )
    expect(out).toEqual(endpoint)
    expect(mocks.regenerateAudioCodesToken).toHaveBeenCalledWith({
      workspaceId: "w-1",
      user: { id: "user-1" },
    })
  })

  test("is built on workspaceActionClient with the workspace id bound", () => {
    // Membership refusal is enforced by `workspaceActionClient`'s middleware
    // (src/lib/safe-action.ts); no unit test covers it. This only pins that
    // the action is built from that client, binding the workspace id first.
    expect(chainCallsAtImport).toEqual(["bindArgsSchemas", "action"])
  })
})
