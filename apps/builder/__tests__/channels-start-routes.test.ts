// @vitest-environment node

import type * as ChatbotxUtilsModule from "@chatbotx.io/utils"
import type { NextRequest } from "next/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// The Messenger, Instagram and Instagram-via-Facebook start routes all run the
// shared `startChannelConnect`: resolve/create the target workspace, start a
// `ConnectSession`, then set its `returnUrl` to the channel's own select page
// (`?session={id}`) in a follow-up call — `startSession` doesn't know the
// session's own id until after it returns. Without that follow-up call, the
// OAuth completion would land on the generic `/connect/{id}` page instead of
// the picker's confirm screen. One route table runs the shared behavior for
// every route; the groups after it cover what only some routes have.
// ---------------------------------------------------------------------------

const {
  mockConnectSessionCancel,
  mockConnectSessionFind,
  mockLoggerError,
  mockLoggerWarn,
  mockFailSession,
  mockFindUserById,
  mockFindWorkspaceById,
  mockGetCurrentUserId,
  mockRedirect,
  mockRequireWorkspacePermission,
  mockResolveOAuthCredential,
  mockStartSession,
  mockTryReuseAuthorization,
  mockUpdateReturnUrl,
  mockWorkspaceCreate,
  mockEnsureConnectTargetForOwner,
  mockSetBindingCookie,
} = vi.hoisted(() => ({
  mockConnectSessionCancel: vi.fn(),
  mockConnectSessionFind: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockFailSession: vi.fn(),
  mockFindUserById: vi.fn(
    async (): Promise<{ id: string; deletionRequestedAt: Date | null }> => ({
      id: "user-1",
      deletionRequestedAt: null,
    }),
  ),
  mockFindWorkspaceById: vi.fn(async () => ({
    id: "ws-1",
    ownerId: "owner-1",
  })),
  mockGetCurrentUserId: vi.fn(
    async (): Promise<string | undefined> => "user-1",
  ),
  mockRedirect: vi.fn((path: string) => {
    const error = new Error(`redirect:${path}`)
    Object.assign(error, { digest: `NEXT_REDIRECT;replace;${path};307;` })
    throw error
  }),
  mockRequireWorkspacePermission: vi.fn(async () => undefined),
  mockResolveOAuthCredential: vi.fn(),
  mockStartSession: vi.fn(),
  mockTryReuseAuthorization: vi.fn(),
  mockUpdateReturnUrl: vi.fn(),
  mockWorkspaceCreate: vi.fn(async (_args?: unknown) => ({
    id: "ws-new",
    ownerId: "user-1",
  })),
  mockEnsureConnectTargetForOwner: vi.fn(),
  mockSetBindingCookie: vi.fn(),
}))

vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mockSetBindingCookie,
}))

vi.mock("@/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: vi.fn(async () => "1"),
}))

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not found")
  }),
  redirect: mockRedirect,
  unstable_rethrow: (error: unknown) => {
    if (
      error instanceof Error &&
      "digest" in error &&
      typeof error.digest === "string" &&
      error.digest.startsWith("NEXT_REDIRECT")
    ) {
      throw error
    }
  },
}))

// The mock request objects below only carry `nextUrl`, not the real
// `url`/`headers` a NextRequest would have — resolve the public URL (used
// to pin the connect session's `originHost`) straight from `nextUrl`.
vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof ChatbotxUtilsModule>()
  return {
    ...actual,
    getPublicUrlFromRequest: (request: { nextUrl: URL }) => request.nextUrl,
  }
})

vi.mock("@chatbotx.io/business", () => ({
  userService: { findById: mockFindUserById },
  workspaceService: {
    findById: mockFindWorkspaceById,
    create: mockWorkspaceCreate,
    ensureConnectTargetForOwner: mockEnsureConnectTargetForOwner,
  },
}))

vi.mock("@chatbotx.io/business/audit", () => ({}))

vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    cancel: mockConnectSessionCancel,
    findByIdForWorkspace: mockConnectSessionFind,
    updateReturnUrl: mockUpdateReturnUrl,
  },
}))

const messengerReuse = { checkAccessToken: vi.fn(), buildAuth: vi.fn() }
const instagramFacebookReuse = {
  checkAccessToken: vi.fn(),
  buildAuth: vi.fn(),
}

vi.mock("@/lib/log", () => ({
  logger: { warn: mockLoggerWarn, error: mockLoggerError, info: vi.fn() },
}))

vi.mock("@/features/channel-connect/lib/reuse-authorization", () => ({
  tryReuseAuthorization: mockTryReuseAuthorization,
}))

vi.mock("@chatbotx.io/connections", () => ({
  // Messenger and Instagram via Facebook declare `reuseAuthorization`.
  CONNECTION_REGISTRY: {
    messenger: { provider: { reuseAuthorization: messengerReuse } },
    instagram: { provider: {} },
    instagramFacebook: {
      provider: { reuseAuthorization: instagramFacebookReuse },
    },
  },
  connectionService: { startSession: mockStartSession },
  failSession: mockFailSession,
}))

vi.mock("@/features/connections/lib/resolve-connect-credential", () => ({
  resolveOAuthCredential: mockResolveOAuthCredential,
}))

vi.mock("@/lib/platform-credential-owner", () => ({
  resolvePlatformOwnerId: vi.fn(async () => "owner-1"),
}))

vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspacePermission: mockRequireWorkspacePermission,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mockGetCurrentUserId,
}))

type StartRoute = {
  label: string
  routePath: string
  /** The path the route is served on. */
  startPath: string
  provider: "messenger" | "instagram" | "instagramFacebook"
  selectPath: string
  /** Set when the provider declares `reuseAuthorization`. */
  reuse?: typeof messengerReuse
}

const startRoutes: StartRoute[] = [
  {
    label: "messenger",
    routePath: "../src/app/(no-sidebar)/channels/create/messenger/route",
    startPath: "/channels/create/messenger",
    provider: "messenger",
    selectPath: "/channels/messenger/select",
    reuse: messengerReuse,
  },
  {
    label: "instagram",
    routePath: "../src/app/(no-sidebar)/channels/instagram/route",
    startPath: "/channels/instagram",
    provider: "instagram",
    selectPath: "/channels/instagram/select",
  },
  {
    label: "instagram-facebook",
    routePath: "../src/app/(no-sidebar)/channels/instagram-facebook/route",
    startPath: "/channels/instagram-facebook",
    provider: "instagramFacebook",
    selectPath: "/channels/instagram-facebook/select",
    reuse: instagramFacebookReuse,
  },
]

const reusingRoutes = startRoutes.filter((route) => route.reuse)

const credential = { clientId: "app-id", clientSecret: "app-secret" }
const callbackUrl = "https://app.example.com/integrations/oauth/callback"
const OAUTH_DIALOG = "https://facebook.com/oauth-dialog"

function requestFor(startPath: string, params: Record<string, string> = {}) {
  const url = new URL(`http://localhost${startPath}`)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return { nextUrl: url } as unknown as NextRequest
}

const requestWithWorkspaceId = (
  startPath: string,
  workspaceId: string | null,
) => requestFor(startPath, workspaceId ? { workspaceId } : {})

beforeEach(() => {
  vi.clearAllMocks()
  mockGetCurrentUserId.mockResolvedValue("user-1")
  mockEnsureConnectTargetForOwner.mockImplementation(
    async (props: {
      ownerId: string
      name: string
      quotaConsumption?: unknown
      tx?: unknown
    }) =>
      await mockWorkspaceCreate({
        data: { name: props.name, ownerId: props.ownerId },
        createdBy: props.ownerId,
        quotaConsumption: props.quotaConsumption,
        tx: props.tx,
      }),
  )
  mockFindWorkspaceById.mockResolvedValue({ id: "ws-1", ownerId: "owner-1" })
  mockResolveOAuthCredential.mockResolvedValue({ credential, callbackUrl })
  mockStartSession.mockResolvedValue({
    session: { id: "session-1" },
    nextAction: { type: "open_url", url: OAUTH_DIALOG },
    browserBindingSecret: "browser-secret",
  })
  mockUpdateReturnUrl.mockResolvedValue({ id: "session-1" })
  mockTryReuseAuthorization.mockResolvedValue({ type: "continue" })
  mockConnectSessionCancel.mockResolvedValue({ id: "old-session" })
  mockConnectSessionFind.mockResolvedValue(undefined)
})

describe.each(startRoutes)("GET $startPath", ({
  routePath,
  startPath,
  provider,
  selectPath,
}) => {
  test("starts an OAuth session, points returnUrl at its own select page, and redirects to the provider's authorize URL", async () => {
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    expect(mockRequireWorkspacePermission).toHaveBeenCalledWith(
      "ws-1",
      "superAdmin",
    )
    expect(mockResolveOAuthCredential).toHaveBeenCalledWith({
      provider,
      ownerId: "owner-1",
    })
    expect(mockFindWorkspaceById).toHaveBeenCalledTimes(1)
    expect(mockStartSession).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider,
      purpose: "connect",
      credential,
      callbackUrl,
      actorUserId: "user-1",
      platformOwnerId: "owner-1",
      originHost: "localhost",
      bindToBrowser: true,
    })
    expect(mockUpdateReturnUrl).toHaveBeenCalledWith({
      id: "session-1",
      returnUrl: `${selectPath}?session=session-1`,
    })
    // The cookie is set before the browser leaves for the provider.
    expect(mockSetBindingCookie).toHaveBeenCalledWith(
      { id: "session-1" },
      "browser-secret",
    )
  })

  test("defers workspace creation into startSession's own transaction when there is no workspaceId yet (first channel ever) — a cancelled/failed start must not leave an empty orphan workspace behind", async () => {
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      `redirect:${OAUTH_DIALOG}`,
    )

    expect(mockRequireWorkspacePermission).not.toHaveBeenCalled()
    // The workspace is minted by `startSession`'s own implementation, in the
    // same transaction as the `ConnectSession` insert — not eagerly by this
    // route — so `workspaceService.create` never runs here; this mock
    // `startSession` never invokes the callback it's handed.
    expect(mockWorkspaceCreate).not.toHaveBeenCalled()
    const startInput = mockStartSession.mock.calls[0]?.[0]
    expect(startInput).not.toHaveProperty("workspaceId")
    expect(startInput?.createWorkspace).toBeTypeOf("function")

    // The callback itself, once invoked (as the real `startSession` does
    // inside its transaction), creates or reuses the owner's empty target.
    await expect(startInput.createWorkspace("tx")).resolves.toEqual({
      id: "ws-new",
      ownerId: "user-1",
    })
    expect(mockEnsureConnectTargetForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      name: "New Workspace",
      quotaConsumption: undefined,
      hostTenantId: "1",
      tx: "tx",
    })
  })

  test("never creates an orphan workspace when startSession fails before reaching the provider — simulated OAuth cancel", async () => {
    mockStartSession.mockRejectedValueOnce(
      new Error("provider rejected the connect attempt"),
    )
    const { GET } = await import(routePath)

    // A connect that never started is a failed connect, not an expired one.
    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/channels/create?error=connectFailed",
    )

    expect(mockWorkspaceCreate).not.toHaveBeenCalled()
    expect(mockStartSession).toHaveBeenCalledWith(
      expect.objectContaining({ createWorkspace: expect.any(Function) }),
    )
  })

  test("rethrows createFirstWorkspace's plan-limit redirect instead of swallowing it as a generic session-start failure", async () => {
    const { workspaceLimitReachedException } = await import(
      "@chatbotx.io/business/errors"
    )
    mockWorkspaceCreate.mockRejectedValueOnce(workspaceLimitReachedException())
    // Mirrors what the real `startSession` does inside its own transaction:
    // invokes the `createWorkspace` callback this route handed it.
    mockStartSession.mockImplementationOnce(
      async (input: { createWorkspace: (tx: unknown) => Promise<unknown> }) =>
        input.createWorkspace("tx"),
    )
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/channels/create?error=workspaceLimitReached",
    )
  })

  test("sends an account pending deletion to the requested page, creating no workspace and logging no start failure", async () => {
    mockFindUserById.mockResolvedValueOnce({
      id: "user-1",
      deletionRequestedAt: new Date(),
    })
    mockStartSession.mockImplementationOnce(
      async (input: { createWorkspace: (tx: unknown) => Promise<unknown> }) =>
        input.createWorkspace("tx"),
    )
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/account/delete?requested=1",
    )
    expect(mockEnsureConnectTargetForOwner).not.toHaveBeenCalled()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })

  test("404s when the owner has no credential configured for the provider, without creating a workspace or reaching reuse", async () => {
    mockResolveOAuthCredential.mockResolvedValue(null)
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "not found",
    )
    expect(mockStartSession).not.toHaveBeenCalled()
    expect(mockWorkspaceCreate).not.toHaveBeenCalled()
    expect(mockTryReuseAuthorization).not.toHaveBeenCalled()
  })

  test("404s when the caller is not signed in", async () => {
    mockGetCurrentUserId.mockResolvedValue(undefined)
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow("not found")
    expect(mockResolveOAuthCredential).not.toHaveBeenCalled()
  })

  test("fails the session and redirects to an error page when startSession returns a non-open_url next action, instead of an unhandled throw", async () => {
    mockStartSession.mockResolvedValue({
      session: { id: "session-1", workspaceId: "ws-1" },
      nextAction: { type: "show_qr", qr: "data:image/png;base64,..." },
    })
    const { GET } = await import(routePath)

    // The workspace the user started in survives the failure, so retrying
    // from the error page connects there instead of minting a new workspace.
    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow(
      "redirect:/channels/create?workspaceId=ws-1&error=connectFailed",
    )
    expect(mockFailSession).toHaveBeenCalledWith(
      { id: "session-1", workspaceId: "ws-1" },
      "internal_error",
    )
  })

  test("a first connect that fails after its session started keeps the workspace it just created", async () => {
    mockStartSession.mockResolvedValue({
      session: { id: "session-1", workspaceId: "ws-new" },
      nextAction: { type: "show_qr", qr: "data:image/png;base64,..." },
    })
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/channels/create?workspaceId=ws-new&error=connectFailed",
    )
  })

  // The route must store a *relative* returnUrl: `connectSessionService
  // .updateReturnUrl`'s real `validateReturnUrl` rejects an absolute value
  // outright. The OAuth callback resolves the path against its own public
  // origin before handing it to `sanitizeReferer` (real, unmocked here),
  // which only accepts absolute URLs.
  test("stores a relative returnUrl that the callback can resolve to an absolute, allowed URL instead of an absolute value the service would reject", async () => {
    const { sanitizeReferer, FALLBACK_REDIRECT } = await import(
      "@/lib/oauth-referer"
    )
    const { GET } = await import(routePath)

    // Origin matches the test env's NEXT_PUBLIC_BUILDER_URL
    // (packages/vitest-config/src/setup-env.ts) exactly, so
    // `isAllowedOrigin` accepts it without needing `customDomainService`.
    const req = {
      nextUrl: new URL(`http://localhost:3123${startPath}?workspaceId=ws-1`),
    } as unknown as NextRequest

    await expect(GET(req)).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    const storedReturnUrl = mockUpdateReturnUrl.mock.calls.at(0)?.[0]
      .returnUrl as string
    expect(storedReturnUrl).toBe(`${selectPath}?session=session-1`)
    expect(storedReturnUrl.startsWith("/")).toBe(true)

    // Simulates the callback's own resolution step against its public origin.
    const resolved = new URL(
      storedReturnUrl,
      "http://localhost:3123",
    ).toString()
    await expect(sanitizeReferer(resolved)).resolves.toBe(resolved)
    await expect(sanitizeReferer(resolved)).resolves.not.toBe(FALLBACK_REDIRECT)
  })
})

describe.each(reusingRoutes)("GET $startPath — authorization reuse", ({
  routePath,
  startPath,
  provider,
  selectPath,
  reuse,
}) => {
  test("redirects to the picker session the reuse minted, handing reuse the session's own select path, without starting OAuth", async () => {
    mockTryReuseAuthorization.mockResolvedValue({
      type: "redirect",
      url: `${selectPath}?session=reused`,
    })
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow(`redirect:${selectPath}?session=reused`)

    const reuseInput = mockTryReuseAuthorization.mock.calls[0]?.[0]
    expect(reuseInput).toMatchObject({
      provider,
      userId: "user-1",
      platformOwnerId: "owner-1",
      credential,
      callbackUrl,
      reuseAuthorization: reuse,
    })
    expect(reuseInput.selectPath("abc")).toBe(`${selectPath}?session=abc`)
    expect(mockStartSession).not.toHaveBeenCalled()
    expect(mockSetBindingCookie).not.toHaveBeenCalled()
  })

  test("forceOAuth=1 skips reuse and opens the consent dialog", async () => {
    const { GET } = await import(routePath)

    await expect(
      GET(requestFor(startPath, { workspaceId: "ws-1", forceOAuth: "1" })),
    ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    expect(mockTryReuseAuthorization).not.toHaveBeenCalled()
    expect(mockStartSession).toHaveBeenCalled()
  })

  test("starts the OAuth session in the workspace reuse already created", async () => {
    mockEnsureConnectTargetForOwner.mockResolvedValueOnce({
      id: "ws-new",
      ownerId: "user-1",
    })
    mockTryReuseAuthorization.mockImplementation(
      async (input: { resolveTargetWorkspace: () => Promise<unknown> }) => {
        await input.resolveTargetWorkspace()
        return { type: "continue" }
      },
    )
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      `redirect:${OAUTH_DIALOG}`,
    )

    expect(mockEnsureConnectTargetForOwner).toHaveBeenCalledTimes(1)
    expect(mockStartSession.mock.calls[0]?.[0]?.workspaceId).toBe("ws-new")
  })

  test("keeps the workspace reuse created in the error redirect when the OAuth session then fails to start", async () => {
    mockEnsureConnectTargetForOwner.mockResolvedValueOnce({
      id: "ws-new",
      ownerId: "user-1",
    })
    mockTryReuseAuthorization.mockImplementation(
      async (input: { resolveTargetWorkspace: () => Promise<unknown> }) => {
        await input.resolveTargetWorkspace()
        return { type: "continue" }
      },
    )
    mockStartSession.mockRejectedValueOnce(new Error("session insert failed"))
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/channels/create?workspaceId=ws-new&error=",
    )
  })

  test("redirects to /channels/create?error=… instead of 500 when reuse hits the first-workspace plan limit", async () => {
    const { workspaceLimitReachedException } = await import(
      "@chatbotx.io/business/errors"
    )
    mockWorkspaceCreate.mockRejectedValueOnce(workspaceLimitReachedException())
    mockTryReuseAuthorization.mockImplementation(
      async (input: { resolveTargetWorkspace: () => Promise<unknown> }) => {
        await input.resolveTargetWorkspace()
        return { type: "continue" }
      },
    )
    const { GET } = await import(routePath)

    await expect(GET(requestWithWorkspaceId(startPath, null))).rejects.toThrow(
      "redirect:/channels/create?error=workspaceLimitReached",
    )

    expect(mockStartSession).not.toHaveBeenCalled()
  })

  test("a provider outage while reusing is warned and the start continues to the consent dialog", async () => {
    const { connectionProviderUnavailableException } = await import(
      "@chatbotx.io/business/errors"
    )
    mockTryReuseAuthorization.mockRejectedValue(
      connectionProviderUnavailableException(503),
    )
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockLoggerError).not.toHaveBeenCalled()
    expect(mockStartSession).toHaveBeenCalledTimes(1)
  })

  test("an unexpected reuse error is logged as an error and the start continues to the consent dialog", async () => {
    mockTryReuseAuthorization.mockRejectedValue(new Error("attach failed"))
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    expect(mockLoggerError).toHaveBeenCalledTimes(1)
    expect(mockStartSession).toHaveBeenCalledTimes(1)
  })

  test("a workspace that cannot be resolved for reuse ends on the error page without creating another workspace", async () => {
    mockFindWorkspaceById.mockRejectedValue(new Error("db down"))
    mockTryReuseAuthorization.mockImplementation(
      async (input: { resolveTargetWorkspace: () => Promise<unknown> }) => {
        await input.resolveTargetWorkspace()
        return { type: "continue" }
      },
    )
    const { GET } = await import(routePath)

    await expect(
      GET(requestWithWorkspaceId(startPath, "ws-1")),
    ).rejects.toThrow("redirect:/channels/create?workspaceId=ws-1&error=")

    expect(mockStartSession).not.toHaveBeenCalled()
    expect(mockWorkspaceCreate).not.toHaveBeenCalled()
  })

  describe("replacesSession", () => {
    const ownSession = {
      id: "old-session",
      workspaceId: "ws-1",
      actorUserId: "user-1",
      provider,
      connectLinkId: null,
    }
    const replacing = async (params: Record<string, string> = {}) => {
      const { GET } = await import(routePath)
      return GET(
        requestFor(startPath, {
          workspaceId: "ws-1",
          forceOAuth: "1",
          replacesSession: "old-session",
          ...params,
        }),
      )
    }

    test("cancels the caller's own session of this provider, then opens the dialog", async () => {
      mockConnectSessionFind.mockResolvedValue(ownSession)

      await expect(replacing()).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

      expect(mockConnectSessionFind).toHaveBeenCalledWith({
        id: "old-session",
        workspaceId: "ws-1",
      })
      expect(mockConnectSessionCancel).toHaveBeenCalledWith({
        id: "old-session",
        workspaceId: "ws-1",
      })
    })

    test.each([
      ["another user's session", { actorUserId: "user-2" }],
      ["another provider's session", { provider: "telegram" }],
      ["a connect-link session", { connectLinkId: "link-1" }],
      ["a session that does not exist", undefined],
    ])("leaves %s alone", async (_name, override) => {
      mockConnectSessionFind.mockResolvedValue(
        override === undefined ? undefined : { ...ownSession, ...override },
      )

      await expect(replacing()).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

      expect(mockConnectSessionCancel).not.toHaveBeenCalled()
    })

    test("a start that 404s on a missing credential cancels nothing", async () => {
      mockConnectSessionFind.mockResolvedValue(ownSession)
      mockResolveOAuthCredential.mockResolvedValue(null)

      await expect(replacing()).rejects.toThrow("not found")

      expect(mockConnectSessionFind).not.toHaveBeenCalled()
      expect(mockConnectSessionCancel).not.toHaveBeenCalled()
    })

    test("ignores the param without a workspace, so a session of another workspace is never read", async () => {
      const { GET } = await import(routePath)

      await expect(
        GET(
          requestFor(startPath, {
            forceOAuth: "1",
            replacesSession: "old-session",
          }),
        ),
      ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

      expect(mockConnectSessionFind).not.toHaveBeenCalled()
    })

    test("a failing cancel only warns and the dialog still opens", async () => {
      mockConnectSessionFind.mockResolvedValue(ownSession)
      const cancelError = new Error("cancel failed")
      mockConnectSessionCancel.mockRejectedValue(cancelError)

      await expect(replacing()).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ err: cancelError, sessionId: "old-session" }),
        expect.any(String),
      )
    })
  })
})

describe("GET /channels/instagram", () => {
  const instagramRoute = "../src/app/(no-sidebar)/channels/instagram/route"

  test("the direct Instagram login, which declares no reuse, never reaches it", async () => {
    const { GET } = await import(instagramRoute)

    await expect(
      GET(requestWithWorkspaceId("/channels/instagram", "ws-1")),
    ).rejects.toThrow(`redirect:${OAUTH_DIALOG}`)

    expect(mockTryReuseAuthorization).not.toHaveBeenCalled()
  })

  test.each([
    "direct",
    "unified",
  ] as const)("asks for the credential of the %s login the dialog picked", async (login) => {
    const { GET } = await import(instagramRoute)

    await expect(
      GET(requestFor("/channels/instagram", { workspaceId: "ws-1", login })),
    ).rejects.toThrow("redirect:")

    expect(mockResolveOAuthCredential).toHaveBeenCalledWith({
      provider: "instagram",
      ownerId: "owner-1",
      instagramLoginType: login,
    })
  })

  test("an unknown login falls back to the credential's default", async () => {
    const { GET } = await import(instagramRoute)

    await expect(
      GET(
        requestFor("/channels/instagram", {
          workspaceId: "ws-1",
          login: "tiktok",
        }),
      ),
    ).rejects.toThrow("redirect:")

    expect(mockResolveOAuthCredential.mock.calls[0]?.[0]).toMatchObject({
      provider: "instagram",
      instagramLoginType: undefined,
    })
  })
})
