// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  connectTargets: vi.fn(),
  failSession: vi.fn(async () => undefined),
  resolveState: vi.fn(),
  readCookie: vi.fn(async () => "cookie"),
  findWorkspace: vi.fn(),
  isIssuerLive: vi.fn(async () => true),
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
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: { isIssuerLive: mocks.isIssuerLive },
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

const submit = async (linkId?: string) => {
  const form = new FormData()
  form.set("targetId", "page-1")
  if (linkId !== undefined) {
    form.set("linkId", linkId)
  }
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

  test("a link whose issuer is no longer an admin of the workspace fails its session at commit", async () => {
    mocks.isIssuerLive.mockResolvedValueOnce(false)
    expect(await submit()).toBe("/connect-link/continue?error=unavailable")
    expect(mocks.isIssuerLive).toHaveBeenCalledWith(state.link)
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

describe("selectConnectLinkTargetAction for an attempt of a standing link", () => {
  const bundleState = {
    ...state,
    link: { ...state.link, id: "20", bundleId: "7" },
  }

  beforeEach(() => {
    mocks.resolveState.mockResolvedValue(bundleState)
    mocks.connectTargets.mockResolvedValue({
      outcomes: [{ targetId: "page-1", status: "connected" }],
    })
  })

  test("a picker rendered for the cookie's own attempt connects and returns with the attempt's id", async () => {
    expect(await submit("20")).toBe("/connect-link/continue?link=20")
    expect(mocks.connectTargets).toHaveBeenCalledTimes(1)
  })

  test("an older attempt's picker never connects into the cookie's attempt, and the page is told which one it was for", async () => {
    // The page then compares the tab's attempt with the cookie's and asks to start again.
    expect(await submit("19")).toBe("/connect-link/continue?link=19")
    expect(mocks.connectTargets).not.toHaveBeenCalled()
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  test.each([
    "not-an-id",
    "99999999999999999999",
  ])("an id that is not a 64-bit id (%s) connects nothing", async (formLinkId) => {
    await submit(formLinkId)
    expect(mocks.connectTargets).not.toHaveBeenCalled()
    expect(mocks.failSession).not.toHaveBeenCalled()
  })

  test("a picker that names no attempt is refused for a standing link, and the page is told which attempt holds the cookie", async () => {
    expect(await submit()).toBe("/connect-link/continue?link=20")
    expect(mocks.connectTargets).not.toHaveBeenCalled()
  })

  test("a one-off link's picker with another link's id is refused too", async () => {
    mocks.resolveState.mockResolvedValue(state)
    await submit("999")
    expect(mocks.connectTargets).not.toHaveBeenCalled()
  })

  test("a rate-limited submit keeps the attempt it was for", async () => {
    mocks.rateLimit.mockResolvedValueOnce({ limited: true })
    expect(await submit("20")).toBe(
      "/connect-link/continue?link=20&error=rateLimited",
    )
    expect(mocks.resolveState).not.toHaveBeenCalled()
  })

  test("a state that is not selecting any more (already connected, or the link changed) keeps the attempt it was for", async () => {
    mocks.resolveState.mockResolvedValue({ kind: "connected" })
    expect(await submit("20")).toBe("/connect-link/continue?link=20")
  })

  test("a missing cookie keeps the attempt it was for", async () => {
    mocks.readCookie.mockResolvedValueOnce(undefined as never)
    expect(await submit("20")).toBe("/connect-link/continue?link=20")
  })

  test("a failure carries the attempt's id and the reason", async () => {
    mocks.connectTargets.mockResolvedValue({
      outcomes: [
        {
          targetId: "page-1",
          status: "limitReached",
          reason: "workspaceLimit",
        },
      ],
    })
    expect(await submit("20")).toBe(
      "/connect-link/continue?link=20&error=limitReached",
    )
  })

  test("a link no longer usable at commit fails its session and keeps the attempt's id", async () => {
    mocks.ownerAccess.mockResolvedValueOnce("blocked" as never)
    expect(await submit("20")).toBe(
      "/connect-link/continue?link=20&error=unavailable",
    )
    expect(mocks.failSession).toHaveBeenCalledWith(
      bundleState.session,
      "expired",
    )
  })
})
