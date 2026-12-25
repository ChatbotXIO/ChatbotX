// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  transition: vi.fn(async () => null),
  releasePendingQuota: vi.fn(async () => undefined),
  markUnhealthyByIdentifier: vi.fn(async () => null),
  updateReturning: vi.fn(async () => [{ pageId: "page-1" }]),
  txUpdateReturning: vi.fn(async () => [{ id: "integration-1" }]),
  findTarget: vi.fn(),
  findConnection: vi.fn(),
  lockConnection: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => {
  const tx = {
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({ returning: mocks.txUpdateReturning })),
      })),
    })),
  }
  return {
    db: {
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({ returning: mocks.updateReturning })),
        })),
      })),
      query: {
        integrationMessengerModel: { findFirst: mocks.findTarget },
      },
      transaction: async (fn: (client: unknown) => unknown) => fn(tx),
    },
    and: vi.fn((...conditions: unknown[]) => ({ and: conditions })),
    eq: vi.fn((field: unknown, value: unknown) => ({ field, value })),
    findOrFail: vi.fn(),
    inArray: vi.fn(),
    sql: vi.fn(),
  }
})

vi.mock("@chatbotx.io/database/auth-cas", () => ({
  accessTokenMatches: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  integrationMessengerModel: {
    id: "id",
    workspaceId: "workspaceId",
    pageId: "pageId",
  },
  tagChannelModel: {},
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  connectionRepository: {
    findByProviderSourceId: mocks.findConnection,
    findByIdForUpdateById: mocks.lockConnection,
  },
  integrationMessengerRepository: { autoRefreshableFilter: vi.fn() },
}))

vi.mock("../src/connection/record-refreshed-auth", () => ({
  recordRefreshedAuth: vi.fn(),
}))

vi.mock("../src/connection/state-service", () => ({
  createPendingRelease: () => ({ current: null }),
  connectionStateService: {
    transition: mocks.transition,
    releasePendingQuota: mocks.releasePendingQuota,
    markUnhealthyByIdentifier: mocks.markUnhealthyByIdentifier,
  },
}))

vi.mock("../src/flow/service", () => ({
  flowService: {},
}))

vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: {
    findOwnerUserIdByWorkspaceId: vi.fn(async () => "owner-1"),
  },
}))

// Dynamic: `vi.mock` calls above are hoisted above any static import of the
// SUT, so importing it must happen after those mocks are registered.
const { messengerIntegrationService } = await import(
  "../src/integration-messenger/service"
)

describe("messengerIntegrationService.markTokenRefreshError", () => {
  const failure = (overrides: { isRevoked?: boolean } = {}) =>
    messengerIntegrationService.markTokenRefreshError({
      id: "integration-1",
      workspaceId: "ws-1",
      error: "boom",
      isRevoked: false,
      expectedAccessToken: "token-0",
      ...overrides,
    })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findTarget.mockResolvedValue({ pageId: "page-1", inboxId: "inbox-1" })
    mocks.findConnection.mockResolvedValue({ id: "conn-1" })
    mocks.lockConnection.mockResolvedValue({
      id: "conn-1",
      status: "connected",
    })
    mocks.txUpdateReturning.mockResolvedValue([{ id: "integration-1" }])
  })

  test("degrades the locked Connection on a transient refresh failure", async () => {
    await failure()

    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "refresh.transient_failure",
        reason: "refresh_failed",
      }),
    )
    expect(mocks.releasePendingQuota).toHaveBeenCalled()
  })

  test("marks the Connection unhealthy when the provider confirms the token was revoked", async () => {
    await failure({ isRevoked: true })

    expect(mocks.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-1",
        event: "auth.revoked",
        reason: "token_revoked",
      }),
    )
  })

  test("a stale failure (the Page re-connected or converted meanwhile) changes nothing", async () => {
    mocks.txUpdateReturning.mockResolvedValue([])

    await failure({ isRevoked: true })

    expect(mocks.transition).not.toHaveBeenCalled()
    expect(mocks.releasePendingQuota).not.toHaveBeenCalled()
  })

  test("no-ops when the satellite row no longer exists", async () => {
    mocks.findTarget.mockResolvedValue(undefined)

    await failure()

    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a transient failure leaves an inactive Connection alone", async () => {
    mocks.lockConnection.mockResolvedValue({
      id: "conn-1",
      status: "disconnected",
    })

    await failure()

    expect(mocks.transition).not.toHaveBeenCalled()
  })

  test("a channel with no Connection row still has its inbox marked on a revocation", async () => {
    mocks.findConnection.mockResolvedValue(undefined)

    await failure({ isRevoked: true })

    expect(mocks.markUnhealthyByIdentifier).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "page-1", inboxId: "inbox-1" }),
    )
  })
})

describe("messengerIntegrationService.updateAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.updateReturning.mockResolvedValue([])
  })

  test("rejects with notFoundException when the update matches zero rows", async () => {
    await expect(
      messengerIntegrationService.updateAuth({
        id: "integration-1",
        workspaceId: "ws-1",
        auth: { token: "x" },
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})
