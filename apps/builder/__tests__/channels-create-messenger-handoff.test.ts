// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockIsCloud, mockGetCurrentUserId, mockRedirect, mockResolveForOwner } =
  vi.hoisted(() => ({
    mockIsCloud: vi.fn(() => true),
    mockGetCurrentUserId: vi.fn(async () => "user-1"),
    mockRedirect: vi.fn((path: string) => {
      throw new Error(`redirect:${path}`)
    }),
    mockResolveForOwner: vi.fn(),
  }))

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not found")
  }),
  redirect: mockRedirect,
}))

vi.mock("@/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/env")>()),
  isCloud: mockIsCloud,
}))

vi.mock("@chatbotx.io/business", () => ({
  templateInstallIntentService: { clear: vi.fn(async () => undefined) },
  platformCredentialService: {
    resolveForOwner: mockResolveForOwner,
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
}))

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

vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: vi.fn(async () => ({
    targetWorkspace: { tenantId: "1", ownerId: "owner-1" },
  })),
}))

vi.mock("@/lib/auth/utils", () => ({ getCurrentUserId: mockGetCurrentUserId }))

vi.mock("@/features/inboxes/components/inbox-select-card", () => ({
  default: () => null,
}))
vi.mock(
  "@/features/integration-instagram/components/instagram-login-select",
  () => ({ InstagramLoginSelect: () => null }),
)
vi.mock("@/features/integration-messenger/components/messenger-create", () => ({
  MessengerCreate: () => null,
}))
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

const { default: CreateChannelPage } = await import(
  "../src/app/(no-sidebar)/channels/create/page"
)

describe("channels/create — hands the messenger channel off to the reuse-check route", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsCloud.mockReturnValue(true)
    mockGetCurrentUserId.mockResolvedValue("user-1")
    mockResolveForOwner.mockImplementation(({ type }: { type: string }) =>
      Promise.resolve(
        type === "messenger" ? { config: {}, publicConfig: {} } : undefined,
      ),
    )
  })

  test("shows the Add Messenger dialog in a workspace, with the reuse-check route as its Facebook login", async () => {
    const element = (await CreateChannelPage({
      searchParams: Promise.resolve({
        channel: "messenger",
        workspaceId: "ws-1",
      }),
    })) as { props: { facebookLoginHref: string; workspaceId: string } }

    expect(element.props).toMatchObject({
      facebookLoginHref: "/channels/create/messenger?workspaceId=ws-1",
      workspaceId: "ws-1",
    })
  })

  test("an account holding no Messenger OAuth credential still gets the dialog, with Facebook login off", async () => {
    mockResolveForOwner.mockResolvedValue(undefined)

    const element = (await CreateChannelPage({
      searchParams: Promise.resolve({
        channel: "messenger",
        workspaceId: "ws-1",
      }),
    })) as { props: { canLoginWithFacebook: boolean } }

    expect(element.props).toMatchObject({
      canLoginWithFacebook: false,
    })
  })

  test("a self-hosted install with no Messenger credential does not offer the connect", async () => {
    mockIsCloud.mockReturnValue(false)
    mockResolveForOwner.mockResolvedValue(undefined)

    const element = (await CreateChannelPage({
      searchParams: Promise.resolve({
        channel: "messenger",
        workspaceId: "ws-1",
      }),
    })) as { props: { canLoginWithFacebook?: boolean } }

    expect(element.props.canLoginWithFacebook).toBeUndefined()
  })

  test("with the OAuth credential, Facebook login is on", async () => {
    const element = (await CreateChannelPage({
      searchParams: Promise.resolve({
        channel: "messenger",
        workspaceId: "ws-1",
      }),
    })) as { props: { canLoginWithFacebook: boolean } }

    expect(element.props.canLoginWithFacebook).toBe(true)
  })

  test("redirects without a query string when there is no workspace yet", async () => {
    await expect(
      CreateChannelPage({
        searchParams: Promise.resolve({
          channel: "messenger",
          workspaceId: null,
        }),
      }),
    ).rejects.toThrow("redirect:/channels/create/messenger")
  })
})
