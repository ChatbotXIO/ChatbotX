// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getIntegrationDestination: vi.fn(),
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversionsService: {
    getIntegrationDestination: mocks.getIntegrationDestination,
  },
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mocks.getCurrentUserAndTargetWorkspace,
}))
vi.mock(
  "@/features/meta-conversions/components/capi-settings-summary-card",
  () => ({
    CapiSettingsSummaryCard: () => null,
  }),
)

const { CapiSettingsSummary } = await import(
  "@/features/meta-conversions/components/capi-settings-summary"
)

const integration = { id: "7", inboxId: "70" }
const memberWith = (permissions: Record<string, boolean>) => ({
  targetWorkspaceMember: { permissions },
})
const propsOf = (element: unknown) =>
  (element as { props: Record<string, unknown> }).props
const render = async (
  overrides: Partial<Parameters<typeof CapiSettingsSummary>[0]> = {},
) =>
  propsOf(
    await CapiSettingsSummary({
      workspaceId: "100",
      channel: "messenger",
      integration,
      connection: "connected",
      ...overrides,
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getIntegrationDestination.mockResolvedValue({
    destinationKey: "meta:messenger:70",
    setup: { classification: "ready", stage: null, steps: [] },
  })
})

describe("CapiSettingsSummary", () => {
  test("reads the destination's setup state for a member who may open Conversions", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(
      memberWith({ conversions: true }),
    )

    const props = await render()

    expect(mocks.getIntegrationDestination).toHaveBeenCalledWith({
      workspaceId: "100",
      channel: "messenger",
      inboxId: "70",
      integrationId: "7",
    })
    expect(props).toMatchObject({
      canOpenConversions: true,
      destinationKey: "meta:messenger:70",
      fallbackStatus: "ready",
      setup: { classification: "ready" },
    })
  })

  test("Analytics alone can open Conversions to read", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(
      memberWith({ analytics: true }),
    )

    expect((await render()).canOpenConversions).toBe(true)
  })

  test("a member without Conversions read access causes no Conversions read at all", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(
      memberWith({ flows: true }),
    )

    const props = await render({ connection: "reconnect" })

    expect(mocks.getIntegrationDestination).not.toHaveBeenCalled()
    expect(props).toMatchObject({
      canOpenConversions: false,
      destinationKey: null,
      setup: null,
      fallbackStatus: "reconnect",
    })
  })

  test("an integration with no destination still renders from the stored connection", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(
      memberWith({ conversions: true }),
    )
    mocks.getIntegrationDestination.mockResolvedValue(null)

    expect(await render({ connection: "notConnected" })).toMatchObject({
      destinationKey: null,
      setup: null,
      fallbackStatus: "notConnected",
    })
  })

  test("an account that cannot use the Conversions API reads unsupported whatever it stores", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(
      memberWith({ conversions: true }),
    )

    expect(
      (await render({ channel: "instagram", unsupported: true }))
        .fallbackStatus,
    ).toBe("unsupported")
  })

  test("a signed-out lookup is treated as no access", async () => {
    mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue(null)

    expect((await render()).canOpenConversions).toBe(false)
    expect(mocks.getIntegrationDestination).not.toHaveBeenCalled()
  })
})
