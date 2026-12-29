// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"

const mocks = vi.hoisted(() => ({
  recordConnectionAuthorization: vi.fn(),
  failSession: vi.fn(),
  create: vi.fn(),
  attachAuthorization: vi.fn(),
  findByProviderAndSourceIdsAnyWorkspace: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderAndSourceIdsAnyWorkspace:
      mocks.findByProviderAndSourceIdsAnyWorkspace,
  },
  integrationInstagramRepository: {},
}))
vi.mock("@chatbotx.io/business/user", () => ({
  userService: {
    recordConnectionAuthorization: mocks.recordConnectionAuthorization,
  },
}))
vi.mock("@chatbotx.io/business/connect-link/issuer-access", () => ({
  resolveIssuerPolicy: vi.fn(),
}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: {},
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: {
    create: mocks.create,
    attachAuthorization: mocks.attachAuthorization,
  },
}))
vi.mock("@chatbotx.io/business/connection", () => ({
  authExpiresAtOf: vi.fn(),
  connectionStateService: {},
  isActiveConnectionStatus: () => false,
  resolveForeignKey: vi.fn(),
  resolveOwnerId: vi.fn(),
  saveOrInsertSatellite: vi.fn(),
  withQuotaCompensation: vi.fn(),
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  connectionAlreadyConnectedException: vi.fn(),
  connectionCredentialsRejectedException: () => new Error("rejected"),
  connectionIdentityMismatchException: vi.fn(),
  connectionNoCandidatesException: () => new Error("no candidates"),
  connectionNotConfiguredException: vi.fn(),
  connectionNotOAuthException: vi.fn(),
  connectionProviderUnavailableException: () => new Error("unavailable"),
  connectionStateMismatchException: vi.fn(),
  connectSessionExpiredException: vi.fn(),
  notFoundException: vi.fn(),
  toPublicErrorMessage: () => "failed",
}))
vi.mock("@chatbotx.io/business/template-install-dispatch", () => ({
  dispatchStagedInstalls: vi.fn(),
}))
vi.mock("@chatbotx.io/business/workspace", () => ({
  compensateWorkspaceQuotaConsumption: vi.fn(),
}))
vi.mock("../src/connect-targets", () => ({ failSession: mocks.failSession }))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
// Real encryption. The stored-candidate schema itself is covered against the
// real `./internal` in `system-user-candidates.test.ts`.
vi.mock("../src/internal", () => ({
  encryptedAuthorizationSchema: {},
  providerFailureStatus: vi.fn(),
  resolveAdapter: vi.fn(),
  subscribeWebhookBestEffort: vi.fn(),
  toConnectionProviderError: (error: unknown) => error,
}))

const { startSystemUserSession } = await import(
  "../src/messenger-system-user-session"
)
const { encryptUtils } = await import("@chatbotx.io/encryption")

const session = {
  id: "s-1",
  workspaceId: "ws-1",
  provider: "messenger",
  purpose: "connect",
  actorUserId: "user-1",
} as never

const systemUserCandidate = (sourceId: string, accessToken: string) => ({
  sourceId,
  displayName: `Page ${sourceId}`,
  auth: {
    authType: "oauth2" as const,
    clientId: "app-1",
    clientSecret: "secret",
    redirectUrl: "https://app.example.test/callback",
    tokens: { accessToken },
    metadata: {
      pageId: sourceId,
      pageName: `Page ${sourceId}`,
      version: "v23.0",
      loginType: "systemUser",
      systemUserId: "su-1",
    },
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByProviderAndSourceIdsAnyWorkspace.mockResolvedValue([])
  mocks.attachAuthorization.mockImplementation(async (input) => input)
})

describe("startSystemUserSession", () => {
  test("creates a connect session for the actor and attaches the candidates without a backup", async () => {
    mocks.create.mockResolvedValue({ session: { ...(session as object) } })

    await startSystemUserSession({
      workspaceId: "ws-1",
      platformOwnerId: "owner-1",
      actorTokenId: "token-1",
      candidates: [systemUserCandidate("p-1", "page-token-1")],
    })

    expect(mocks.create).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "messenger",
      purpose: "connect",
      platformOwnerId: "owner-1",
      // Marks the session as one started from a pasted token, the only kind
      // the picker lets an own-app-only account connect from.
      requestContext: { kind: "messengerSystemUserToken" },
      // No OAuth round trip, so nothing to bind to a browser.
      bindToBrowser: false,
      actorTokenId: "token-1",
    })
    expect(mocks.recordConnectionAuthorization).not.toHaveBeenCalled()
    expect(mocks.attachAuthorization).toHaveBeenCalledTimes(1)
  })

  test("only the selectable candidate is stored encrypted, bound to the session", async () => {
    mocks.create.mockResolvedValue({ session: { ...(session as object) } })

    await startSystemUserSession({
      workspaceId: "ws-1",
      platformOwnerId: "owner-1",
      actorUserId: "user-1",
      candidates: [
        systemUserCandidate("p-1", "page-token-1"),
        {
          ...systemUserCandidate("p-2", ""),
          unavailableReason: "missingAccessToken",
        },
      ],
    })

    const attached = mocks.attachAuthorization.mock.calls[0]?.[0]
    expect(attached.targets).toEqual([
      expect.objectContaining({ id: "p-1", selectable: true }),
      expect.objectContaining({
        id: "p-2",
        selectable: false,
        disabledReason: "missingAccessToken",
      }),
    ])
    const stored = await encryptUtils.decryptObject(
      attached.encryptedAuth,
      z.array(z.object({ sourceId: z.string(), auth: z.unknown() })),
      "connect-session:s-1",
    )
    expect(stored).toHaveLength(1)
    expect(stored[0]?.sourceId).toBe("p-1")
  })

  test("a token that listed no Page ends the session", async () => {
    mocks.create.mockResolvedValue({ session: { ...(session as object) } })

    await expect(
      startSystemUserSession({
        workspaceId: "ws-1",
        platformOwnerId: "owner-1",
        actorUserId: "user-1",
        candidates: [],
      }),
    ).rejects.toThrow("no candidates")
    expect(mocks.failSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s-1" }),
      "no_candidates",
    )
  })
})
