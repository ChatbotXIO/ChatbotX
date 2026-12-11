// @vitest-environment node

import { beforeEach, expect, test, vi } from "vitest"

const mockHasWorkspacePermission = vi.fn()
const mockUpdateSettings = vi.fn()
const SUPER_ADMIN_ERROR_RE = /super admin/i

vi.mock("@/lib/safe-action", () => {
  const chain: Record<string, unknown> = {}
  chain.bindArgsSchemas = () => chain
  chain.inputSchema = () => chain
  chain.action = (fn: unknown) => fn
  return { workspaceActionClient: chain }
})
vi.mock("@/lib/auth/permission-routes", () => ({
  hasWorkspacePermission: mockHasWorkspacePermission,
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationSeedanceService: { updateSettings: mockUpdateSettings },
}))

const { updateSeedanceSettingsAction } = await import(
  "../src/features/integration-seedance/actions/update.action"
)

const run = () =>
  (updateSeedanceSettingsAction as (props: unknown) => Promise<unknown>)({
    bindArgsParsedInputs: ["workspace-1"],
    ctx: { workspaceMemberPermissions: {} },
    parsedInput: { resolution: "720p" },
  })

beforeEach(() => {
  vi.clearAllMocks()
})

test("rejects a member without superAdmin before anything is written", async () => {
  mockHasWorkspacePermission.mockReturnValue(false)
  await expect(run()).rejects.toThrow(SUPER_ADMIN_ERROR_RE)
  expect(mockUpdateSettings).not.toHaveBeenCalled()
})

test("lets a super admin save the settings", async () => {
  mockHasWorkspacePermission.mockReturnValue(true)
  await run()
  expect(mockUpdateSettings).toHaveBeenCalledWith({
    resolution: "720p",
    workspaceId: "workspace-1",
  })
})
