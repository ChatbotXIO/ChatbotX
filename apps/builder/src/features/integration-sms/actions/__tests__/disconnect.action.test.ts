// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

type ActionArgs = {
  bindArgsParsedInputs: [string, string]
  ctx: { user: { id: string } }
}

const mocks = vi.hoisted(() => ({
  disconnectSmsChannel: vi.fn(async () => undefined),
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
vi.mock("../../lib/connect-twilio-sms", () => ({
  disconnectSmsChannel: mocks.disconnectSmsChannel,
}))

await import("../disconnect.action")

describe("disconnectSmsAction", () => {
  test("disconnect action calls disconnectSmsChannel", async () => {
    await (mocks.handler as (args: ActionArgs) => Promise<unknown>)({
      bindArgsParsedInputs: ["w-1", "10"],
      ctx: { user: { id: "user-1" } },
    })
    expect(mocks.disconnectSmsChannel).toHaveBeenCalledWith({
      workspaceId: "w-1",
      id: "10",
      user: { id: "user-1" },
    })
  })
})
