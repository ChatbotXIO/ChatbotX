// @vitest-environment node

/**
 * Marketing Messages is a Marketing API (Ads) grant: its OAuth dialog and token
 * exchange use the code-owned Ads version, while the identity lookup stays on
 * the Messenger integration's own version. A stored `auth.version` or the
 * Messenger credential's version never decides the Ads version.
 */

import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"

const mocks = vi.hoisted(() => ({
  upsertAuth: vi.fn(),
  resolveForOwner: vi.fn(),
  getFacebookUser: vi.fn(),
  redirect: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  facebookMarketingMessagesService: { upsertAuth: mocks.upsertAuth },
  integrationMetaCatalogService: {},
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@chatbotx.io/integration-messenger", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-messenger")
  >()),
  getFacebookUser: mocks.getFacebookUser,
}))
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn() } }))
vi.mock("@/lib/oauth-state-nonce", () => ({
  withOAuthNonce: async (_callbackPath: string, state: object) => ({
    ...state,
    nonce: "nonce-1",
  }),
}))
vi.mock("@/lib/safe-action", () => ({
  workspaceActionClient: {
    bindArgsSchemas: () => ({ action: (handler: unknown) => handler }),
  },
}))
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }))
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }))
vi.mock("@/lib/domain", () => ({
  getOriginUrlFromHeader: vi.fn(async () => "https://app.example.com"),
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) =>
      `https://broker.example.com${path}`,
  ),
}))

const { storeMarketingMessagesConnection } = await import(
  "@/app/integrations/[...integration]/callback-stores"
)
const { connectMarketingMessagesAction } = await import(
  "@/features/facebook-marketing-messages/actions/connect.action"
)

const credentialConfig = {
  clientId: "client-1",
  clientSecret: "secret-1",
  marketingMessagesConfigId: "cfg-1",
  version: "v23.0",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveForOwner.mockResolvedValue({ config: credentialConfig })
  mocks.getFacebookUser.mockResolvedValue({ id: "fb-user-1" })
})

describe("Marketing Messages Ads version", () => {
  // Builder tests have no shared MSW setup: listen here, and never reach Meta.
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }))
  afterEach(() => server.resetHandlers())
  afterAll(() => server.close())

  test("the OAuth dialog uses the Ads version, not the credential's", async () => {
    await (
      connectMarketingMessagesAction as unknown as (args: {
        ctx: { workspace: { id: string } }
      }) => Promise<unknown>
    )({ ctx: { workspace: { id: "ws_1" } } })

    const url = new URL(mocks.redirect.mock.calls[0]?.[0] as string)
    expect(url.pathname).toBe("/v27.0/dialog/oauth")
  })

  test("token exchange uses the Ads version and the stored grant carries no version", async () => {
    const paths: string[] = []
    server.use(
      http.get("https://graph.facebook.com/*", ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json({ access_token: "token", expires_in: 3600 })
      }),
    )

    await storeMarketingMessagesConnection({
      credentialConfig,
      code: "code",
      callbackUrl: "https://broker.example.com/integrations/messenger/callback",
      workspaceId: "ws_1",
    })

    expect(paths).toEqual([
      "/v27.0/oauth/access_token",
      "/v27.0/oauth/access_token",
    ])
    expect(mocks.upsertAuth.mock.calls[0]?.[0].auth).not.toHaveProperty(
      "version",
    )
    // Identity lookup is a Messenger-integration call: it keeps that version.
    expect(mocks.getFacebookUser).toHaveBeenCalledWith("token", "v23.0")
  })
})
