// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

// The ElevenLabs and Seedance keys are paid-provider credentials on the
// super-admin settings page: a member calling the server action directly must
// not replace or remove them (the action client alone only checks membership).

const mocks = vi.hoisted(() => ({
  connectFromCredentials: vi.fn(),
  connectionDisconnect: vi.fn(),
  elevenLabsDisconnect: vi.fn(),
  findByProviderSourceId: vi.fn(),
  seedanceDisconnect: vi.fn(),
}))

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return {
    workspaceActionClient: chain,
    workspaceActionClientAllowExpired: chain,
  }
})
vi.mock("@/features/common/schema", () => ({ workspaceIdrequestParams: [] }))
vi.mock("@/lib/auth/permission-required-exception", () => ({
  permissionRequiredException: async () =>
    Object.assign(new Error("permission required"), {
      code: "permissionRequired",
    }),
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: {
    connectFromCredentials: mocks.connectFromCredentials,
    disconnect: mocks.connectionDisconnect,
  },
}))
vi.mock("@chatbotx.io/business/connection", () => ({
  connectionStateService: {
    findByProviderSourceId: mocks.findByProviderSourceId,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  dispatchAuditRecordSafely: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationElevenLabsService: { disconnect: mocks.elevenLabsDisconnect },
  integrationSeedanceService: { disconnect: mocks.seedanceDisconnect },
}))

const { connectElevenLabsAction } = await import(
  "@/features/integration-elevenlabs/actions/connect.action"
)
const { disconnectElevenLabsAction } = await import(
  "@/features/integration-elevenlabs/actions/disconnect.action"
)
const { connectSeedanceAction } = await import(
  "@/features/integration-seedance/actions/connect.action"
)
const { disconnectSeedanceAction } = await import(
  "@/features/integration-seedance/actions/disconnect.action"
)

type ActionHandler = (props: {
  bindArgsParsedInputs: [string]
  ctx: { workspaceMemberPermissions: Record<string, boolean> }
  parsedInput?: Record<string, unknown>
}) => Promise<unknown>

const member = { broadcast: true, superAdmin: false }
const superAdmin = { superAdmin: true }

const cases = [
  {
    action: connectElevenLabsAction,
    name: "connect ElevenLabs",
    written: () => mocks.connectFromCredentials,
  },
  {
    action: connectSeedanceAction,
    name: "connect Seedance",
    written: () => mocks.connectFromCredentials,
  },
  {
    action: disconnectElevenLabsAction,
    name: "disconnect ElevenLabs",
    written: () => mocks.elevenLabsDisconnect,
  },
  {
    action: disconnectSeedanceAction,
    name: "disconnect Seedance",
    written: () => mocks.seedanceDisconnect,
  },
]

const run = (action: unknown, permissions: Record<string, boolean>) =>
  (action as ActionHandler)({
    bindArgsParsedInputs: ["workspace-1"],
    ctx: { workspaceMemberPermissions: permissions },
    parsedInput: { apiKey: "key" },
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByProviderSourceId.mockResolvedValue(undefined)
})

describe.each(cases)("$name", ({ action, written }) => {
  test("refuses a member who is not a super admin, before anything is written", async () => {
    await expect(run(action, member)).rejects.toMatchObject({
      code: "permissionRequired",
    })
    expect(written()).not.toHaveBeenCalled()
    expect(mocks.findByProviderSourceId).not.toHaveBeenCalled()
  })

  test("lets a super admin through", async () => {
    await run(action, superAdmin)
    expect(written()).toHaveBeenCalled()
  })
})
