// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connectTargets: vi.fn(),
  failSession: vi.fn(async () => undefined),
  resolveState: vi.fn(),
  readCookie: vi.fn(async () => "cookie"),
  findWorkspace: vi.fn(),
  ownerAccess: vi.fn(async () => null),
  rateLimit: vi.fn(async () => ({ limited: false })),
}))

class RedirectSignal extends Error {
  to: string
  constructor(to: string) {
    super(to)
    this.to = to
  }
}

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to)
  },
}))
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: () => false,
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { connectTargets: mocks.connectTargets },
  failSession: mocks.failSession,
}))
vi.mock("@/features/connect-links/lib/link-cookie", () => ({
  readConnectLinkCookie: mocks.readCookie,
  setConnectLinkCookie: vi.fn(),
}))
vi.mock("@/features/connect-links/lib/resolve-link-state", () => ({
  resolveConnectLinkStateForBrowser: mocks.resolveState,
}))
vi.mock("@/features/connect-links/lib/start-link-session", () => ({
  startConnectLinkSession: vi.fn(),
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  checkApiRateLimit: mocks.rateLimit,
}))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "1.2.3.4",
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: mocks.ownerAccess,
}))

const { selectConnectLinkTargetAction } = await import(
  "../src/app/connect-link/actions"
)

const state = {
  kind: "selecting",
  session: { id: "s1", workspaceId: "ws-1", provider: "messenger" },
  link: {
    id: "link-1",
    workspaceId: "ws-1",
    issuerUserId: "u1",
    provider: "messenger",
  },
}

const submit = async () => {
  const form = new FormData()
  form.set("targetId", "page-1")
  try {
    await selectConnectLinkTargetAction(form)
  } catch (err) {
    if (err instanceof RedirectSignal) {
      return err.to
    }
    throw err
  }
  return
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveState.mockResolvedValue(state)
  mocks.findWorkspace.mockResolvedValue({ id: "ws-1", ownerId: "o1" })
})

describe("selectConnectLinkTargetAction outcomes", () => {
  test.each([
    [{ status: "limitReached", reason: "workspaceLimit" }, "limitReached"],
    [{ status: "duplicated", reason: "alreadyConnected" }, "duplicated"],
    [{ status: "failed", reason: "providerRejected" }, "providerRejected"],
    [{ status: "failed", reason: "internalError" }, "internal"],
    [{ status: "failed", reason: "unknown" }, "unavailable"],
  ])("a failed outcome %j redirects with ?error=%s", async (outcome, reason) => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [{ targetId: "page-1", ...outcome }],
    })
    expect(await submit()).toBe(`/connect-link/continue?error=${reason}`)
  })

  test("an inProgress outcome continues without failing the in-flight session", async () => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [
        { targetId: "page-1", status: "failed", reason: "inProgress" },
      ],
    })
    expect(await submit()).toBe("/connect-link/continue")
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  test("terminal reasons release the link through failSession", async () => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [{ targetId: "page-1", status: "failed", reason: "unknown" }],
    })
    await submit()
    expect(mocks.failSession).toHaveBeenCalledTimes(1)
  })

  test("a link no longer usable at commit fails its session and says so", async () => {
    mocks.findWorkspace.mockResolvedValue({ id: "ws-1", ownerId: "o1" })
    mocks.ownerAccess.mockResolvedValueOnce("blocked" as never)
    expect(await submit()).toBe("/connect-link/continue?error=unavailable")
    expect(mocks.failSession).toHaveBeenCalledWith(state.session, "expired")
    expect(mocks.connectTargets).not.toHaveBeenCalled()
  })

  test("a duplicate keeps the picker without failing the session", async () => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [
        {
          targetId: "page-1",
          status: "duplicated",
          reason: "alreadyConnected",
        },
      ],
    })
    await submit()
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  test("a connected outcome redirects to the plain continue page", async () => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [{ targetId: "page-1", status: "connected" }],
    })
    expect(await submit()).toBe("/connect-link/continue")
  })
})
