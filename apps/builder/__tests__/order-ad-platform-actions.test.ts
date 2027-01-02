// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type Step = (args: ActionArgs) => Promise<void>

type ActionArgs = {
  bindArgsParsedInputs: [string]
  parsedInput: Record<string, unknown>
  ctx: {
    isSupportSession: boolean
    workspaceMemberPermissions: Record<string, boolean>
  }
}

const mocks = vi.hoisted(() => ({
  updateGoogle: vi.fn(),
  updateTiktok: vi.fn(),
}))

// The client carries the same gates as `adsActionClient`: the `ads`
// permission, then whatever `use` adds.
vi.mock("@/lib/safe-action", async () => {
  const { hasWorkspacePermission } = await import(
    "@/lib/auth/permission-routes"
  )
  const clientOf = (steps: Step[]) => {
    const client = {
      use: (
        middleware: (input: {
          ctx: ActionArgs["ctx"]
          next: () => Promise<void>
        }) => Promise<unknown>,
      ) =>
        clientOf([
          ...steps,
          async ({ ctx }) => {
            await middleware({ ctx, next: async () => undefined })
          },
        ]),
      bindArgsSchemas: () => client,
      inputSchema: () => client,
      action:
        (run: (args: ActionArgs) => Promise<unknown>) =>
        async (args: ActionArgs) => {
          for (const step of steps) {
            await step(args)
          }
          return await run(args)
        },
    }
    return client
  }
  const requireAds: Step = ({ ctx }) =>
    hasWorkspacePermission(ctx.workspaceMemberPermissions, "ads")
      ? Promise.resolve()
      : Promise.reject(
          Object.assign(new Error("no"), { code: "permissionRequired" }),
        )
  return {
    adsActionClient: clientOf([requireAds]),
    adsActionClientAllowExpired: clientOf([requireAds]),
    workspaceActionClient: clientOf([]),
    workspaceActionClientAllowExpired: clientOf([]),
  }
})
vi.mock("next-safe-action", () => ({
  createMiddleware: () => ({ define: (middleware: unknown) => middleware }),
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@chatbotx.io/business", () => ({
  updateGoogleAdsOrderPurchase: mocks.updateGoogle,
  tiktokEventsService: { update: mocks.updateTiktok },
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

const { updateGoogleAdsOrderPurchaseAction } = await import(
  "@/features/integration-google-ads/actions/update-order-purchase.action"
)
const { updateTiktokOrderPurchaseAction } = await import(
  "@/features/tiktok-events/actions/tiktok-events.action"
)

const GOOGLE_INPUT = { enabled: true, conversionActionId: "42" }
const TIKTOK_INPUT = { orderPurchaseEnabled: false }

const actions = [
  {
    name: "Google Ads",
    action: updateGoogleAdsOrderPurchaseAction,
    input: GOOGLE_INPUT,
    write: mocks.updateGoogle,
    supportCode: "googleAdsSupportSession",
  },
  {
    name: "TikTok",
    action: updateTiktokOrderPurchaseAction,
    input: TIKTOK_INPUT,
    write: mocks.updateTiktok,
    supportCode: "tiktokEventsSupportSession",
  },
] as const

const run = (
  action: (typeof actions)[number]["action"],
  parsedInput: Record<string, unknown>,
  ctx: Partial<ActionArgs["ctx"]> = {},
) =>
  (action as unknown as (args: ActionArgs) => Promise<unknown>)({
    bindArgsParsedInputs: ["1"],
    parsedInput,
    ctx: {
      isSupportSession: false,
      workspaceMemberPermissions: { ads: true, superAdmin: true },
      ...ctx,
    },
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe.each(actions)("the $name order setting", ({
  action,
  input,
  write,
  supportCode,
}) => {
  test("a super admin may change it", async () => {
    await run(action, input)
    expect(write).toHaveBeenCalledOnce()
  })

  test("a member without ads is refused", async () => {
    await expect(
      run(action, input, {
        workspaceMemberPermissions: { ecommerce: true },
      }),
    ).rejects.toMatchObject({ code: "permissionRequired" })
    expect(write).not.toHaveBeenCalled()
  })

  test("a support session is refused", async () => {
    await expect(
      run(action, input, {
        isSupportSession: true,
        workspaceMemberPermissions: { superAdmin: true },
      }),
    ).rejects.toMatchObject({ code: supportCode })
    expect(write).not.toHaveBeenCalled()
  })
})

test("the TikTok setting needs a super admin, not only ads", async () => {
  await expect(
    run(updateTiktokOrderPurchaseAction, TIKTOK_INPUT, {
      workspaceMemberPermissions: { ads: true },
    }),
  ).rejects.toThrow("errors.superAdminRequired")
  expect(mocks.updateTiktok).not.toHaveBeenCalled()
})
