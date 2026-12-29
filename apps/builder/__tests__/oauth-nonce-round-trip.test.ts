// @vitest-environment node

/**
 * The real nonce module end to end: a start builds its state with
 * `withOAuthNonce`, the state travels through the provider as the encoded
 * `state` param, and the callback's `consumeOAuthNonce` accepts it from the
 * same browser's cookies — once per start style (a server action, the
 * `/channels/create/[channel]` start route, a reconnect action). Only the
 * cookie jar, the session and the services around the starts are faked.
 */

import type { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import type { OAuthBoundState } from "@/lib/oauth-state-nonce"

const jar = vi.hoisted(() => {
  const store = new Map<string, string>()
  return {
    store,
    api: {
      set: (name: string, value: string) => {
        store.set(name, value)
      },
      get: (name: string) =>
        store.has(name) ? { name, value: store.get(name) } : undefined,
      delete: (target: string | { name: string }) => {
        store.delete(typeof target === "string" ? target : target.name)
      },
    },
  }
})

const mocks = vi.hoisted(() => ({
  resolveForOwner: vi.fn(),
  redirect: vi.fn((target: string) => {
    throw new Error(`redirect:${target}`)
  }),
}))

vi.mock("next/headers", () => ({ cookies: async () => jar.api }))
vi.mock("server-only", () => ({}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: async () => "user-1",
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  platformCredentialService: { resolveForOwner: mocks.resolveForOwner },
  zaloIntegrationService: { findById: vi.fn(async () => ({ id: "iz-1" })) },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@/lib/safe-action", () => {
  const chain = {
    bindArgsSchemas: () => chain,
    inputSchema: () => chain,
    action: (handler: unknown) => handler,
  }
  return { workspaceActionClient: chain }
})
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound")
  },
  redirect: mocks.redirect,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}))
vi.mock("@/lib/domain", () => ({
  getOriginFromHeader: vi.fn(async () => "https://app.example.com"),
  getOriginUrlFromHeader: vi.fn(async () => "https://app.example.com"),
}))
vi.mock("@/lib/log", () => ({ logger: { info: vi.fn(), debug: vi.fn() } }))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
  resolvePlatformOwnerId: vi.fn(async () => "owner-1"),
}))
vi.mock("@/lib/provider-origin", () => ({
  buildProviderCallbackUrl: vi.fn(
    async (_credential: unknown, path: string) =>
      `https://broker.example.com${path}`,
  ),
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: vi.fn(async () => ({
    targetWorkspace: { tenantId: "tenant-1" },
  })),
}))
vi.mock("@/lib/workspace/resolve-visible-channels", () => ({
  resolveCreatableChannels: vi.fn(async () => ["threads", "zalo", "tiktok"]),
}))

const { consumeOAuthNonce } = await import("@/lib/oauth-state-nonce")
const { decodeOAuthState } = await import("@/lib/oauth-state")
const { connectLeadAdsAction } = await import(
  "@/features/facebook-lead-ad-automation/actions/connect-lead-ads.action"
)
const { reconnectZaloAction } = await import(
  "@/features/integration-zalo/actions/reconnect.action"
)
const { GET: startChannelConsent } = await import(
  "@/app/(no-sidebar)/channels/create/[channel]/route"
)

const REDIRECTED = /^redirect:/

type Handler = (args: unknown) => Promise<unknown>
/** The decoded state, as the callback reads it back. */
type ReturnedState = OAuthBoundState & { nonce: string; referer: string }

/** Runs a start that ends in `redirect()` and returns the `state` the provider will hand back. */
const startAndReadState = async (
  run: () => Promise<unknown>,
): Promise<ReturnedState> => {
  await expect(run()).rejects.toThrow(REDIRECTED)
  const authUrl = new URL(mocks.redirect.mock.calls.at(-1)?.[0] as string)
  return decodeOAuthState(
    authUrl.searchParams.get("state") ?? "",
  ) as ReturnedState
}

const START_STYLES = [
  {
    name: "server action (Lead Ads)",
    provider: "messenger",
    run: () =>
      (connectLeadAdsAction as unknown as Handler)({
        ctx: { user: { id: "user-1" }, workspace: { id: "1" } },
      }),
  },
  {
    name: "start route (Threads)",
    provider: "threads",
    run: () =>
      startChannelConsent(
        {
          nextUrl: new URL(
            "https://app.example.com/channels/create/threads?workspaceId=1",
          ),
        } as unknown as NextRequest,
        { params: Promise.resolve({ channel: "threads" }) },
      ),
  },
  {
    name: "reconnect action (Zalo)",
    provider: "zalo",
    run: () =>
      (reconnectZaloAction as unknown as Handler)({
        bindArgsParsedInputs: ["1", "iz-1"],
        ctx: {
          workspace: { id: "1" },
          workspaceMemberPermissions: { superAdmin: true },
        },
      }),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long")
  jar.store.clear()
  mocks.resolveForOwner.mockResolvedValue({
    userId: null,
    config: {
      clientId: "client-1",
      clientSecret: "secret-1",
      version: "v23.0",
    },
    publicConfig: { clientId: "client-1" },
  })
})

describe.each(START_STYLES)("$name", (style) => {
  test("the state the provider hands back is accepted once, from this browser", async () => {
    const state = await startAndReadState(style.run)

    expect(state.workspaceId).toBe("1")
    await expect(
      consumeOAuthNonce(state.nonce, style.provider, state),
    ).resolves.toBe(true)
    await expect(
      consumeOAuthNonce(state.nonce, style.provider, state),
    ).resolves.toBe(false)
  })

  test("the same state with its workspace edited is refused", async () => {
    const state = await startAndReadState(style.run)

    await expect(
      consumeOAuthNonce(state.nonce, style.provider, {
        ...state,
        workspaceId: "2",
      }),
    ).resolves.toBe(false)
  })
})
