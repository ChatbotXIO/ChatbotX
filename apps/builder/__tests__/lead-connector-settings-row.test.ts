// @vitest-environment node

/** Whether the settings list shows the row, and what its page is given. */

import type { ReactElement } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  resolveForOwner: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  connectionStateService: { list: mocks.list },
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  workspaceService: {
    findById: async ({ id }: { id: string }) => ({
      id,
      ownerId: "9",
      tenantId: "1",
    }),
  },
}))
vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: { isAvailable: async () => true },
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: async () => "owner-1",
}))
vi.mock("@/lib/workspace/resolve-lead-connector-name", () => ({
  resolveLeadConnectorName: async () => "Acme CRM",
}))
// The page only hands the row its view; the row's actions are not run here.
vi.mock("@/features/integration-lead-connector/actions/connect.action", () => ({
  connectLeadConnectorAction: {},
}))
vi.mock(
  "@/features/integration-lead-connector/actions/reconnect.action",
  () => ({ reconnectLeadConnectorAction: {} }),
)
vi.mock(
  "@/features/integration-lead-connector/actions/disconnect.action",
  () => ({ disconnectLeadConnectorAction: {} }),
)
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found")
  },
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({}),
  usePathname: () => "",
}))

const { default: Layout } = await import(
  "../src/app/space/[workspaceId]/(settings)/settings/integrations/layout"
)
const { default: Page } = await import(
  "../src/app/space/[workspaceId]/(settings)/settings/integrations/crm/page"
)
const { INTEGRATION_SETTINGS_REGISTRY } = await import(
  "@/features/integrations/settings-registry"
)

const params = Promise.resolve({ workspaceId: "1" })
type ShellProps = {
  hiddenSlugs: string[]
  labelOverrides?: Record<string, string>
}
const layout = async () =>
  ((await Layout({ params })) as ReactElement<ShellProps>).props

const CONNECTION = {
  id: "77",
  workspaceId: "1",
  integrationId: "88",
  sourceId: "location-secret-id",
  status: "needs_reauth",
  displayName: "Main account",
  lastError: "raw LeadConnector error",
  auth: { tokens: { accessToken: "secret-token" } },
}
const connected = () =>
  mocks.list.mockResolvedValue({ data: [CONNECTION], count: 1 })
const keys = () =>
  mocks.resolveForOwner.mockResolvedValue({
    config: { clientId: "app-1", clientSecret: "secret-key" },
  })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue({ data: [], count: 0 })
  mocks.resolveForOwner.mockResolvedValue(null)
})

describe("settings list", () => {
  test("has a neutral crm row", () => {
    expect(
      INTEGRATION_SETTINGS_REGISTRY.find((entry) => entry.slug === "crm"),
    ).toMatchObject({ onlyWhen: "leadConnectorAvailable" })
  })

  test("hides the row with no keys and no connection", async () => {
    expect((await layout()).hiddenSlugs).toContain("crm")
  })

  test("shows the row under its custom name once keys are configured", async () => {
    keys()

    const props = await layout()

    expect(props.hiddenSlugs).not.toContain("crm")
    expect(props.labelOverrides).toEqual({ crm: "Acme CRM" })
    expect(mocks.resolveForOwner).toHaveBeenCalledWith({
      ownerId: "owner-1",
      type: "leadConnector",
    })
  })

  test("keeps the row for an existing connection after the keys are gone", async () => {
    connected()

    expect((await layout()).hiddenSlugs).not.toContain("crm")
  })
})

describe("crm page", () => {
  test("passes the row a small view with no auth, ids or raw errors", async () => {
    keys()
    connected()

    const element = (await Page({ params })) as ReactElement

    expect(element.props).toEqual({
      workspaceId: "1",
      name: "Acme CRM",
      isConfigured: true,
      connection: { status: "needs_reauth", accountName: "Main account" },
    })
  })

  test("says when nothing is connected", async () => {
    keys()

    const element = (await Page({ params })) as ReactElement

    expect(element.props).toMatchObject({ connection: null })
  })
})
