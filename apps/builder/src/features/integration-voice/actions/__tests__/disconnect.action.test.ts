// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

type ActionArgs = {
  bindArgsParsedInputs: [string, string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  disconnectVoiceChannel: vi.fn(async () => undefined),
  handler: undefined as ((args: ActionArgs) => Promise<unknown>) | undefined,
}))

vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => chain,
    action: (handler: (args: ActionArgs) => Promise<unknown>) => {
      mocks.handler = handler
      return handler
    },
  }
  return { workspaceActionClientAllowExpired: chain }
})
vi.mock("@/features/common/schema", () => ({
  workspaceIdAndIdRequestParams: [],
}))
vi.mock("../../lib/connect-twilio", () => ({
  disconnectVoiceChannel: mocks.disconnectVoiceChannel,
}))

await import("../disconnect.action")

describe("disconnectVoiceAction", () => {
  test("disconnects through the shared lib as the signed-in user", async () => {
    await (mocks.handler as (args: ActionArgs) => Promise<unknown>)({
      bindArgsParsedInputs: ["w-1", "10"],
      ctx: { user: { id: "user-1" } },
    })
    expect(mocks.disconnectVoiceChannel).toHaveBeenCalledWith({
      workspaceId: "w-1",
      id: "10",
      user: { id: "user-1" },
    })
  })
})
