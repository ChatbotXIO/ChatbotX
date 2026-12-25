// @vitest-environment node

import { readdirSync } from "node:fs"
import { join } from "node:path"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockResolveGuardedWorkspaceId,
  mockResolveMemberGuardedWorkspace,
  mockRequireWorkspacePermission,
  mockGetCurrentUserAndTargetWorkspace,
  mockGetCurrentUserId,
  mockNotFound,
  mockRedirect,
  mockInboxCardList,
} = vi.hoisted(() => ({
  mockResolveGuardedWorkspaceId: vi.fn(async () => "1"),
  mockResolveMemberGuardedWorkspace: vi.fn(async () => ({
    workspaceId: "1",
    canManage: false,
  })),
  mockRequireWorkspacePermission: vi.fn(async () => ({
    targetWorkspace: { tenantId: "1" },
  })),
  mockGetCurrentUserAndTargetWorkspace: vi.fn(),
  mockGetCurrentUserId: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error("not found")
  }),
  mockRedirect: vi.fn(),
  mockInboxCardList: vi.fn(() => null),
}))

vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: mockRequireWorkspacePermission,
  resolveGuardedWorkspaceId: mockResolveGuardedWorkspaceId,
  resolveMemberGuardedWorkspace: mockResolveMemberGuardedWorkspace,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: mockGetCurrentUserAndTargetWorkspace,
  getCurrentUserId: mockGetCurrentUserId,
}))

vi.mock("@/features/analytics/components/analytics-channel-filter", () => ({
  AnalyticsChannelFilter: () => null,
}))

vi.mock("next/navigation", () => ({
  notFound: mockNotFound,
  redirect: mockRedirect,
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))

vi.mock("@chatbotx.io/analytics-nextjs/components/contacts-dashboard", () => ({
  ContactsDashboard: () => null,
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => false,
  templateInstallIntentService: { clear: vi.fn(async () => undefined) },
  isWorkspaceScheduledForDeletion: (
    workspace:
      | { scheduledDeletionAt?: Date | string | null }
      | null
      | undefined,
  ) => Boolean(workspace?.scheduledDeletionAt),
  inboxService: {
    distinctConnectedChannels: vi.fn(async () => []),
    listAnalyticsFilterOptions: vi.fn(async () => []),
    find: vi.fn(async () => ({ markReadOnOutbound: false })),
  },
  integrationWebchatService: {
    findByIdForWorkspace: vi.fn(async () => ({})),
  },
  platformCredentialService: {
    resolveForOwner: vi.fn(async () => null),
    findOwnerApp: vi.fn(async () => undefined),
  },
  tenantService: {
    resolveVisibleChannels: vi.fn(async () => [
      "instagram",
      "messenger",
      "smtp",
      "telegram",
      "tiktok",
      "webchat",
      "whatsapp",
      "zalo",
    ]),
  },
  workspaceService: {
    find: vi.fn(async () => ({ ownerId: "owner-1" })),
  },
}))

// The pending-approval channel allowlist (Threads) reads the session. These
// suites cover tenant channel policy, not that gate, so it is stubbed as
// "previewer" and passes every channel through untouched.
vi.mock("@/lib/workspace/preview-channels", () => ({
  PREVIEW_CHANNELS: ["threads"],
  canSeePreviewChannels: vi.fn(async () => true),
  filterPreviewChannels: vi.fn(async (channels: string[]) => [...channels]),
}))

vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: vi.fn(async () => "1"),
}))

vi.mock("@/lib/platform-credential-owner", () => ({
  resolvePlatformOwnerId: vi.fn(async () => "owner-1"),
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
}))

vi.mock("@/lib/workspace-quota", () => ({
  resolveWorkspaceBlockState: vi.fn(async () => ({
    blocked: false,
    blockReason: null,
  })),
  getWorkspaceBlockStateForRender: vi.fn(async () => ({
    blocked: false,
    blockReason: null,
  })),
}))

vi.mock("@/features/inboxes/components/inbox-card-list", () => ({
  InboxCardList: mockInboxCardList,
}))

vi.mock("@/features/inboxes/queries", () => ({
  listInboxes: vi.fn(async () => ({ data: [] })),
  listInboxContactCounts: vi.fn(async () => ({ data: [] })),
}))

vi.mock("@/features/inboxes/components/inbox-select-card", () => ({
  default: () => null,
}))

vi.mock(
  "@/features/integration-instagram/components/instagram-login-select",
  () => ({
    InstagramLoginSelect: () => null,
  }),
)

vi.mock("@/features/integration-telegram/components/telegram-connect", () => ({
  TelegramConnect: () => null,
}))

vi.mock("@/features/integration-tiktok/libs/tiktok", () => ({
  generateTiktokRedirectUri: vi.fn(async () => ""),
}))

vi.mock("@/features/integration-webchat/simple-create-webchat", () => ({
  SimpleCreateWebchat: () => null,
}))

vi.mock("@/features/integration-whatsapp/components/whatsapp-create", () => ({
  default: () => null,
}))

vi.mock("@/features/integration-zalo/libs/zalo", () => ({
  generateZaloRedirectUri: vi.fn(async () => ""),
}))

vi.mock(
  "@/features/integration-webchat/components/create-webchat-form",
  () => ({
    CreateWebchatForm: () => null,
  }),
)

vi.mock(
  "@/features/integration-webchat/components/update-webchat-form",
  () => ({
    UpdateWebchatForm: () => null,
  }),
)

vi.mock(
  "@/features/integration-instagram/components/update-instagram-form",
  () => ({
    UpdateInstagramForm: () => null,
  }),
)

vi.mock("@/features/integration-instagram/queries", () => ({
  findIntegrationInstagram: vi.fn(async () => ({})),
}))

vi.mock("@/components/app-breadcrumb", () => ({
  AppBreadcrumb: () => null,
}))

vi.mock(
  "@/features/integration-messenger/components/messenger-setting-tabs",
  () => ({
    MessengerSettingTabs: () => null,
  }),
)

vi.mock(
  "@/features/integration-whatsapp/components/whatsapp-setting-tabs",
  () => ({
    WhatsappSettingTabs: () => null,
  }),
)

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()

  return {
    ...actual,
    getIdFromParams: (
      params: Record<string, string | null | undefined>,
      key: string,
    ) => params[key] ?? null,
  }
})

vi.mock(
  "@/features/integration-whatsapp/profile/update-whatsapp-profile",
  () => ({
    UpdateWhatsappProfile: () => null,
  }),
)

const { default: CreateChannelPage } = await import(
  "../src/app/(no-sidebar)/channels/create/page"
)
const { default: DashboardLayout } = await import(
  "../src/app/space/[workspaceId]/dashboard/(analytics)/layout"
)
const { default: MessengerLayout } = await import(
  "../src/app/space/[workspaceId]/messengers/[id]/layout"
)
const { default: UpdateInstagramPage } = await import(
  "../src/app/space/[workspaceId]/instagrams/[id]/edit/page"
)
const { default: WebchatEditPage } = await import(
  "../src/app/space/[workspaceId]/webchats/[id]/edit/page"
)
const { default: CreateWebchatPage } = await import(
  "../src/app/space/[workspaceId]/webchats/create/page"
)
const { default: WhatsappLayout } = await import(
  "../src/app/space/[workspaceId]/(integrations)/whatsapps/[id]/layout"
)
const { default: WhatsappAdminLayout } = await import(
  "../src/app/space/[workspaceId]/(integrations)/whatsapps/[id]/(admin)/layout"
)

const whatsappRouteDir = join(
  import.meta.dirname,
  "../src/app/space/[workspaceId]/(integrations)/whatsapps/[id]",
)
const PAGE_OR_ROUTE_FILE = /^(page|route)\.[jt]sx?$/
const routeSegments = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

const basePermissions = {
  superAdmin: false,
  analytics: false,
  flows: false,
  contacts: false,
  onlyAssignedContacts: false,
  emailAndPhone: false,
  broadcast: false,
  ecommerce: false,
  triggers: false,
  webhooks: false,
  conversions: false,
}

describe("channel route guards", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCurrentUserId.mockResolvedValue("user-1")
  })

  test("guards workspace-scoped channel creation on /channels/create", async () => {
    await expect(
      CreateChannelPage({
        searchParams: Promise.resolve({
          channel: "whatsapp",
          workspaceId: "1",
        }),
      }),
    ).resolves.toBeDefined()

    expect(mockRequireWorkspacePermission).toHaveBeenCalledWith(
      "1",
      "superAdmin",
    )
  })

  test("does not require workspace permission for the new-workspace flow", async () => {
    await expect(
      CreateChannelPage({
        searchParams: Promise.resolve({
          channel: "whatsapp",
          workspaceId: null,
        }),
      }),
    ).resolves.toBeDefined()

    expect(mockRequireWorkspacePermission).not.toHaveBeenCalled()
  })

  test("hides the dashboard add-channel card for non-superAdmins", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { mustChangePassword: false },
      targetWorkspace: { ownerId: "owner-1" },
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          analytics: true,
        },
      },
    })

    const dashboardTree = await DashboardLayout({
      children: null,
      params: Promise.resolve({ workspaceId: "1" }),
    })
    renderToStaticMarkup(dashboardTree)

    expect(mockInboxCardList).toHaveBeenCalledWith(
      expect.objectContaining({
        allowAddNew: false,
        workspaceId: "1",
      }),
      undefined,
    )
  })

  test("shows the dashboard add-channel card for superAdmins", async () => {
    mockGetCurrentUserAndTargetWorkspace.mockResolvedValue({
      user: { mustChangePassword: false },
      targetWorkspace: { ownerId: "owner-1" },
      targetWorkspaceMember: {
        permissions: {
          ...basePermissions,
          analytics: true,
          superAdmin: true,
        },
      },
    })

    const dashboardTree = await DashboardLayout({
      children: null,
      params: Promise.resolve({ workspaceId: "1" }),
    })
    renderToStaticMarkup(dashboardTree)

    expect(mockInboxCardList).toHaveBeenCalledWith(
      expect.objectContaining({
        allowAddNew: true,
        workspaceId: "1",
      }),
      undefined,
    )
  })

  test("guards messenger, instagram, webchat and whatsapp edit surfaces for superAdmins", async () => {
    await expect(
      MessengerLayout({
        children: null,
        params: Promise.resolve({ workspaceId: "1", id: "11" }),
      }),
    ).resolves.toBeDefined()
    await expect(
      UpdateInstagramPage({
        params: Promise.resolve({ workspaceId: "1", id: "12" }),
      }),
    ).resolves.toBeDefined()
    await expect(
      WebchatEditPage({
        params: Promise.resolve({ workspaceId: "1", id: "13" }),
      }),
    ).resolves.toBeDefined()
    await expect(
      CreateWebchatPage({
        params: Promise.resolve({ workspaceId: "1" }),
      }),
    ).resolves.toBeDefined()
    await expect(
      WhatsappAdminLayout({
        children: null,
        params: Promise.resolve({ workspaceId: "1", id: "14" }),
      }),
    ).resolves.toBeNull()

    expect(mockResolveGuardedWorkspaceId).toHaveBeenCalledWith(
      expect.any(Promise),
      "superAdmin",
    )
    expect(mockRequireWorkspacePermission).toHaveBeenCalledWith(
      "1",
      "superAdmin",
    )
  })

  test.each([
    false,
    true,
  ])("the whatsapp layout only requires membership and hands canManage=%s to the tabs and breadcrumb", async (canManage) => {
    mockResolveMemberGuardedWorkspace.mockResolvedValueOnce({
      workspaceId: "1",
      canManage,
    })

    const tree = (await WhatsappLayout({
      children: null,
      params: Promise.resolve({ workspaceId: "1", id: "14" }),
    })) as ReactElement<{ children: ReactElement[] }>
    const [breadcrumb, tabs] = tree.props.children

    expect(mockResolveMemberGuardedWorkspace).toHaveBeenCalledWith(
      expect.any(Promise),
    )
    expect(mockResolveGuardedWorkspaceId).not.toHaveBeenCalled()
    expect((tabs.props as { canManage: boolean }).canManage).toBe(canManage)
    expect(
      (breadcrumb.props as { items: { href: string }[] }).items[0]?.href,
    ).toBe(canManage ? "/space/1/settings/channels" : "")
  })

  test("the (admin) layout keeps its routes super-admin only", async () => {
    await WhatsappAdminLayout({
      children: null,
      params: Promise.resolve({ workspaceId: "1", id: "14" }),
    })

    expect(mockResolveGuardedWorkspaceId).toHaveBeenCalledWith(
      expect.any(Promise),
      "superAdmin",
    )
  })

  test("the 11 whatsapp admin routes live under (admin) and meta-business-agent does not", () => {
    expect(routeSegments(join(whatsappRouteDir, "(admin)"))).toEqual([
      "account-healths",
      "ads",
      "automation",
      "calls",
      "capi",
      "ecommerce",
      "flows",
      "message-templates",
      "profile",
      "settings",
      "useful-links",
    ])
    // Every other route is open to members; only the agent tab exists today.
    expect(
      routeSegments(whatsappRouteDir).filter((name) => name !== "(admin)"),
    ).toEqual(["meta-business-agent"])
    // A page or route handler directly in [id]/ would skip the (admin) guard.
    expect(
      readdirSync(whatsappRouteDir).filter((name) =>
        PAGE_OR_ROUTE_FILE.test(name),
      ),
    ).toEqual([])
  })
})
