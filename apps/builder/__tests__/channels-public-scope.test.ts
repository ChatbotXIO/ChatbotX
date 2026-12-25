// @vitest-environment node

import { describe, expect, test, vi } from "vitest"
import { z } from "zod"

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy }
})

vi.mock("@chatbotx.io/database/repositories", () => ({
  integrationMessengerRepository: { listPersonasByWorkspaceId: vi.fn() },
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  selectRegisteredPersonas: vi.fn(() => []),
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  userPersistentMenuService: {},
  resolveTenantSettings: vi.fn(),
  integrationSmtpService: {},
  messengerIntegrationService: { updateTagSync: vi.fn() },
  zaloIntegrationService: { updateTagSync: vi.fn() },
  integrationWebchatService: {},
  tiktokIntegrationService: {
    setCommentToMessage: vi.fn(),
    refreshCommentToMessage: vi.fn(),
  },
  channelIntegrationService: { list: vi.fn(), get: vi.fn() },
  coexistService: { enable: vi.fn(), disable: vi.fn() },
  integrationWhatsappService: {
    updateHandoverResumeFlow: vi.fn(),
    setCoexist: vi.fn(),
  },
  channelIntegrationChannels: z.enum([
    "whatsapp",
    "messenger",
    "instagram",
    "zalo",
    "tiktok",
  ]),
  webchatConnectConfigSchema: z.object({
    hideHeader: z.boolean().default(false),
    showLogo: z.boolean().default(true),
    hideMessageInput: z.boolean().default(false),
    enable: z.boolean().default(true),
  }),
}))

vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { connectSelfServeChannel: vi.fn() },
}))

// The settings writers reach Facebook/Instagram; only the scope wiring is
// under test here.
vi.mock(
  "@/features/integration-messenger/lib/update-messenger-settings",
  () => ({
    updateMessenger: vi.fn(),
  }),
)
vi.mock(
  "@/features/integration-instagram/lib/update-instagram-settings",
  () => ({
    updateInstagram: vi.fn(),
  }),
)
vi.mock(
  "@/features/integration-messenger/actions/disconnect-messenger",
  () => ({
    disconnectMessenger: vi.fn(),
  }),
)
vi.mock(
  "@/features/integration-instagram/actions/disconnect-instagram",
  () => ({
    disconnectInstagram: vi.fn(),
  }),
)

const workspaceTokenAuthAPIForScope = vi.hoisted(() =>
  vi.fn((_scope: string) => {
    const chain = {
      route: vi.fn(() => chain),
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn(() => ({})),
    }
    return chain
  }),
)

vi.mock("@/features/integration-whatsapp/lib/coexist-trigger-sync", () => ({
  triggerSync: vi.fn(),
}))
vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

await import("@/features/user-persistent-menus/api/public")
const userPersistentMenusCallCount =
  workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-webchat/api/public")
const webchatsCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-smtp/api/public")
const smtpCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/personas/api/public")
const personasCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/channel-integrations/api/public")
const channelIntegrationsCallCount =
  workspaceTokenAuthAPIForScope.mock.calls.length

// The System User connect routes are covered by messenger-system-user-api.test.ts.
vi.mock("@/features/integration-messenger/lib/system-user-connect", () => ({
  connectSystemUserPages: vi.fn(),
  previewSystemUserPages: vi.fn(),
  buildMessengerCallbackUrl: vi.fn(),
}))
vi.mock("@chatbotx.io/connections/messenger-system-user", () => ({
  replacePageToken: vi.fn(),
}))

await import("@/features/integration-messenger/api/public")
const messengerCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-zalo/api/public")
const zaloCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-instagram/api/public")
const instagramCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-tiktok/api/public")
const tiktokCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/bot-simulator/api/public")
const botSimulatorCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

await import("@/features/integration-sms/api/public")
const smsCallCount = workspaceTokenAuthAPIForScope.mock.calls.length

const allScopeCalls = workspaceTokenAuthAPIForScope.mock.calls.map(
  (call) => call[0],
)

describe("channels public router scope wiring", () => {
  test("user-persistent-menus/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(0, userPersistentMenusCallCount)).toEqual([
      "channels",
    ])
  })

  test("integration-webchat/api/public.ts registers under the 'channels' scope", () => {
    expect(
      allScopeCalls.slice(userPersistentMenusCallCount, webchatsCallCount),
    ).toEqual(["channels"])
  })

  test("integration-smtp/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(webchatsCallCount, smtpCallCount)).toEqual([
      "channels",
    ])
  })

  test("personas/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(smtpCallCount, personasCallCount)).toEqual([
      "channels",
    ])
  })

  test("channel-integrations/api/public.ts registers under the 'channels' scope, plus 'ads' for the custom CAPI connection", () => {
    expect(
      allScopeCalls.slice(personasCallCount, channelIntegrationsCallCount),
    ).toEqual(["channels", "ads"])
  })

  test("integration-messenger/api/public.ts registers under the 'channels' scope", () => {
    expect(
      allScopeCalls.slice(channelIntegrationsCallCount, messengerCallCount),
    ).toEqual(["channels"])
  })

  test("integration-zalo/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(messengerCallCount, zaloCallCount)).toEqual([
      "channels",
    ])
  })

  test("integration-instagram/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(zaloCallCount, instagramCallCount)).toEqual([
      "channels",
    ])
  })

  test("integration-tiktok/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(instagramCallCount, tiktokCallCount)).toEqual([
      "channels",
    ])
  })

  test("bot-simulator/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(tiktokCallCount, botSimulatorCallCount)).toEqual(
      ["channels"],
    )
  })

  test("integration-sms/api/public.ts registers under the 'channels' scope", () => {
    expect(allScopeCalls.slice(botSimulatorCallCount, smsCallCount)).toEqual([
      "channels",
    ])
  })
})
