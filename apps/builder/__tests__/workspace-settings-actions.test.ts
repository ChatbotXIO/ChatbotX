// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const SUPER_ADMIN_ERROR = "t:errors.superAdminRequired"

type Ctx = { workspaceMemberPermissions: Record<string, boolean> }
type Handler = (args: {
  bindArgsParsedInputs: [string]
  parsedInput: Record<string, unknown>
  ctx: Ctx
}) => Promise<unknown>

function makeChainSpy() {
  const bindArgsSchemas = vi.fn()
  const inputSchema = vi.fn()
  const action = vi.fn()
  const chain = { bindArgsSchemas, inputSchema, action }
  bindArgsSchemas.mockReturnValue(chain)
  inputSchema.mockReturnValue(chain)
  action.mockImplementation((handler: Handler) => handler)
  return chain
}

const workspaceActionClientChain = makeChainSpy()
const allowScheduledDeletionChain = makeChainSpy()

const { mockUpdate, mockUpdateSettings } = vi.hoisted(() => ({
  mockUpdate: vi.fn(),
  mockUpdateSettings: vi.fn(),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => `t:${key}`,
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))
vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: workspaceActionClientChain,
  workspaceActionClientAllowScheduledDeletion: allowScheduledDeletionChain,
}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { update: mockUpdate, updateSettings: mockUpdateSettings },
}))
vi.mock("@/features/common/schema", () => ({ workspaceIdrequestParams: [] }))

const {
  updateWorkspaceBasicAction,
  updateWorkspaceAdvancedAction,
  updateSmartResponseDelayAction,
} = await import("../src/features/workspaces/actions/update-workspace-action")

const basic = updateWorkspaceBasicAction as unknown as Handler
const advanced = updateWorkspaceAdvancedAction as unknown as Handler
const delay = updateSmartResponseDelayAction as unknown as Handler

const admin: Ctx = { workspaceMemberPermissions: { superAdmin: true } }
const nonAdmin: Ctx = { workspaceMemberPermissions: { flows: true } }
// A support session's synthetic membership is FULL_WORKSPACE_MEMBER_PERMISSIONS
// (superAdmin: true), so it reaches the action as the same shape as an admin.
const supportSession: Ctx = {
  workspaceMemberPermissions: { superAdmin: true, flows: true },
}

const basicInput = {
  name: "Acme",
  timeDisplayFormat: "12-hour",
}

const advancedInput = {
  defaultReply: "flow-1",
  targetCountry: "VN",
  language: "vi",
  timezone: "Asia/Ho_Chi_Minh",
  brandColor: "#016DFF",
  developmentMode: false,
  timeDisplayFormat: "12-hour",
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("updateWorkspaceBasicAction", () => {
  test("rejects a non-admin member without calling the service", async () => {
    await expect(
      basic({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: basicInput,
        ctx: nonAdmin,
      }),
    ).rejects.toThrow(SUPER_ADMIN_ERROR)

    expect(mockUpdate).not.toHaveBeenCalled()
  })

  test("saves for an admin and forwards every field", async () => {
    await basic({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: basicInput,
      ctx: admin,
    })

    expect(mockUpdate).toHaveBeenCalledWith({ id: "ws-1", data: basicInput })
  })

  test("saves for a support session", async () => {
    await basic({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: basicInput,
      ctx: supportSession,
    })

    expect(mockUpdate).toHaveBeenCalledWith({ id: "ws-1", data: basicInput })
  })
})

describe("updateWorkspaceAdvancedAction", () => {
  test("rejects a non-admin member without calling the service", async () => {
    await expect(
      advanced({
        bindArgsParsedInputs: ["ws-1"],
        parsedInput: advancedInput,
        ctx: nonAdmin,
      }),
    ).rejects.toThrow(SUPER_ADMIN_ERROR)

    expect(mockUpdateSettings).not.toHaveBeenCalled()
  })

  test("saves through updateSettings for an admin and forwards every field", async () => {
    await advanced({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: advancedInput,
      ctx: admin,
    })

    expect(mockUpdateSettings).toHaveBeenCalledWith({
      id: "ws-1",
      data: advancedInput,
    })
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  test("saves for a support session", async () => {
    await advanced({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: advancedInput,
      ctx: supportSession,
    })

    expect(mockUpdateSettings).toHaveBeenCalledTimes(1)
  })

  test('an empty Default Reply from the form clears it instead of looking up flow ""', async () => {
    await advanced({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { ...advancedInput, defaultReply: "" },
      ctx: admin,
    })

    expect(mockUpdateSettings).toHaveBeenCalledWith({
      id: "ws-1",
      data: { ...advancedInput, defaultReply: null },
    })
  })
})

describe("updateSmartResponseDelayAction", () => {
  test("the bot reply delay goes through updateSettings", async () => {
    await delay({
      bindArgsParsedInputs: ["ws-1"],
      parsedInput: { smartResponseDelaySeconds: 30 },
      ctx: nonAdmin,
    })

    expect(mockUpdateSettings).toHaveBeenCalledWith({
      id: "ws-1",
      data: { smartResponseDelaySeconds: 30 },
    })
  })
})
