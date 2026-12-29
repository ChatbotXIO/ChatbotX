// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  recordConnectionAuthorization: vi.fn(),
  listCandidates: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {},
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
  connectSessionService: {},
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
  connectionCredentialsRejectedException: vi.fn(),
  connectionIdentityMismatchException: vi.fn(),
  connectionNoCandidatesException: () => new Error("no candidates"),
  connectionNotConfiguredException: vi.fn(),
  connectionNotOAuthException: vi.fn(),
  connectionProviderUnavailableException: vi.fn(),
  connectionStateMismatchException: vi.fn(),
  connectSessionExpiredException: vi.fn(),
  notFoundException: vi.fn(),
  toPublicErrorMessage: vi.fn(),
}))
vi.mock("@chatbotx.io/business/template-install-dispatch", () => ({
  dispatchStagedInstalls: vi.fn(),
}))
vi.mock("@chatbotx.io/business/workspace", () => ({
  compensateWorkspaceQuotaConsumption: vi.fn(),
}))
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: {} }))
vi.mock("../src/connect-targets", () => ({ failSession: vi.fn() }))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/internal", () => ({
  encryptedAuthorizationSchema: {},
  providerFailureStatus: vi.fn(),
  resolveAdapter: () => ({
    provider: { listCandidates: mocks.listCandidates },
  }),
  subscribeWebhookBestEffort: vi.fn(),
  toConnectionProviderError: (error: unknown) => error,
}))

const { listAndAttachCandidates } = await import("../src/connect-session-flow")

const baseSession = {
  id: "s-1",
  workspaceId: "ws-1",
  provider: "messenger",
  purpose: "connect",
  actorUserId: "agency-user",
} as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listCandidates.mockResolvedValue([])
})

describe("authorization backup (invariant 26)", () => {
  test("a connect-link session never backs the customer's grant up to the issuing user", async () => {
    await listAndAttachCandidates(
      { ...(baseSession as object), connectLinkId: "link-1" } as never,
      { authType: "none" } as never,
      { verifiedActor: false },
    ).catch(() => undefined)

    expect(mocks.recordConnectionAuthorization).toHaveBeenCalledTimes(1)
    expect(mocks.recordConnectionAuthorization.mock.calls[0]?.[0].userId).toBe(
      null,
    )
  })

  test("a regular session still records against its actor user", async () => {
    await listAndAttachCandidates(baseSession, { authType: "none" } as never, {
      verifiedActor: false,
    }).catch(() => undefined)

    expect(mocks.recordConnectionAuthorization.mock.calls[0]?.[0].userId).toBe(
      "agency-user",
    )
  })
})
