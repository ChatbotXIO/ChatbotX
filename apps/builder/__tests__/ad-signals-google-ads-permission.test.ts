// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type ActionArgs = {
  bindArgsParsedInputs: [string]
  parsedInput: Record<string, unknown>
  ctx: {
    user: { id: string }
    isSupportSession: boolean
    workspaceMemberPermissions: Record<string, boolean>
  }
}

const mocks = vi.hoisted(() => ({
  updateOrderAdSignals: vi.fn(),
  run: undefined as ((args: unknown) => Promise<unknown>) | undefined,
}))

vi.mock("@/lib/safe-action", () => {
  const client = {
    bindArgsSchemas: () => client,
    inputSchema: () => client,
    action: (fn: (args: unknown) => Promise<unknown>) => {
      mocks.run = fn
      return fn
    },
  }
  return { workspaceActionClient: client }
})
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@chatbotx.io/business", () => ({
  updateOrderAdSignals: mocks.updateOrderAdSignals,
}))
vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: vi.fn(),
}))
vi.mock("@/features/common/schema", () => ({ workspaceIdrequestParams: [] }))
vi.mock("@/features/ecommerce-settings/schema/ad-signals", () => ({
  updateOrderAdSignalsRequest: {},
}))

await import("@/features/ecommerce-settings/actions/update-ad-signals.action")

const save = (
  ctx: Partial<ActionArgs["ctx"]>,
  parsedInput: Record<string, unknown> = { googleAds: { enabled: true } },
) =>
  mocks.run?.({
    bindArgsParsedInputs: ["1"],
    parsedInput,
    ctx: {
      user: { id: "7" },
      isSupportSession: false,
      workspaceMemberPermissions: {},
      ...ctx,
    },
  } satisfies ActionArgs)

describe("order ad signals: Google Ads needs the permission of its own settings page", () => {
  beforeEach(() => {
    mocks.updateOrderAdSignals.mockReset()
  })

  test("a member with ads may change it", async () => {
    await save({ workspaceMemberPermissions: { ads: true } })
    expect(mocks.updateOrderAdSignals).toHaveBeenCalledOnce()
  })

  test("a member without ads is refused", async () => {
    await expect(
      save({ workspaceMemberPermissions: { ecommerce: true } }),
    ).rejects.toMatchObject({ code: "permissionRequired" })
    expect(mocks.updateOrderAdSignals).not.toHaveBeenCalled()
  })

  test("a support session is refused", async () => {
    await expect(
      save({
        isSupportSession: true,
        workspaceMemberPermissions: { superAdmin: true },
      }),
    ).rejects.toMatchObject({ code: "googleAdsSupportSession" })
  })

  test("another platform does not ask for it", async () => {
    await save({}, { tiktok: { enabled: true } })
    expect(mocks.updateOrderAdSignals).toHaveBeenCalledOnce()
  })
})
