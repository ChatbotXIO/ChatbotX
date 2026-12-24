// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not found")
  }),
  findTrigger: vi.fn(),
  findWebhook: vi.fn(),
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mocks.getCurrentUserAndTargetWorkspace,
}))
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/lib/workspace/require-not-scheduled-for-deletion", () => ({
  enforceWorkspaceNotScheduledForDeletionFromRequest: vi.fn(
    async () => undefined,
  ),
}))
vi.mock("@/features/folders/provider/folder-store-context", () => ({
  FolderStoreProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("@chatbotx.io/business", () => ({
  ecommerceSettingsService: { storeSource: vi.fn(async () => null) },
}))
vi.mock("@/features/triggers/queries", () => ({
  findTrigger: mocks.findTrigger,
}))
vi.mock("@/features/webhooks/queries", () => ({
  findWebhook: mocks.findWebhook,
}))
vi.mock("@/features/triggers/update-trigger-form", () => ({
  default: () => null,
}))
vi.mock("@/features/webhooks/update-webhook-form", () => ({
  default: () => null,
}))
vi.mock("@/features/templates/components/locked-editor-guard", () => ({
  LockedEditorGuard: ({ children }: { children: unknown }) => children,
}))

const { default: TriggersLayout } = await import(
  "../src/app/space/[workspaceId]/(has-folder)/triggers/layout"
)
const { default: WebhooksLayout } = await import(
  "../src/app/space/[workspaceId]/(has-folder)/webhooks/layout"
)
const { default: UpdateTriggerPage } = await import(
  "../src/app/space/[workspaceId]/triggers/[id]/edit/page"
)
const { default: UpdateWebhookPage } = await import(
  "../src/app/space/[workspaceId]/webhooks/[id]/edit/page"
)

const basePermissions = {
  superAdmin: false,
  analytics: true,
  flows: true,
  contacts: true,
  onlyAssignedContacts: false,
  emailAndPhone: true,
  broadcast: true,
  ecommerce: true,
  triggers: false,
  webhooks: false,
  conversions: false,
}

const workspaceId = "11640681410281472"
const layoutProps = {
  children: null,
  params: Promise.resolve({ workspaceId }),
}
const pageProps = { params: Promise.resolve({ workspaceId, id: "5" }) }

function mockMember(permissions: Partial<typeof basePermissions>) {
  mocks.getCurrentUserAndTargetWorkspace.mockResolvedValue({
    targetWorkspace: { id: workspaceId },
    targetWorkspaceMember: {
      permissions: { ...basePermissions, ...permissions },
    },
  })
}

const sections = [
  {
    key: "triggers",
    otherKey: "webhooks",
    layout: TriggersLayout,
    page: UpdateTriggerPage,
    find: mocks.findTrigger,
  },
  {
    key: "webhooks",
    otherKey: "triggers",
    layout: WebhooksLayout,
    page: UpdateWebhookPage,
    find: mocks.findWebhook,
  },
] as const

describe.each(sections)("$key route guards", ({
  key,
  otherKey,
  layout,
  page,
  find,
}) => {
  beforeEach(() => {
    vi.clearAllMocks()
    find.mockResolvedValue({ id: "5" })
  })

  test("a non-super-admin holding the key reaches the layout and the edit page", async () => {
    mockMember({ [key]: true })

    await expect(layout(layoutProps)).resolves.toBeDefined()
    await expect(page(pageProps)).resolves.toBeDefined()
    expect(mocks.notFound).not.toHaveBeenCalled()
  })

  test("a member with every other section but not this key gets a 404 before any query", async () => {
    mockMember({ [otherKey]: true, conversions: true })

    await expect(layout(layoutProps)).rejects.toThrow("not found")
    await expect(page(pageProps)).rejects.toThrow("not found")
    expect(find).not.toHaveBeenCalled()
  })

  test("a super admin still reaches both", async () => {
    mockMember({ superAdmin: true })

    await expect(layout(layoutProps)).resolves.toBeDefined()
    await expect(page(pageProps)).resolves.toBeDefined()
  })
})
