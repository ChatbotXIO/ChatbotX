// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  startSession: vi.fn(),
  readCookie: vi.fn(async (): Promise<string | undefined> => "link-1.nonce"),
  setLinkCookie: vi.fn(async () => undefined),
  setBindingCookie: vi.fn(async () => undefined),
  rateLimit: vi.fn(async () => ({ limited: false })),
}))

class RedirectSignal extends Error {
  to: string
  constructor(to: string) {
    super(to)
    this.to = to
  }
}

const TOKEN = `cbx_cl_${"a".repeat(43)}`

vi.mock("server-only", () => ({}))
vi.mock("next/headers", () => ({ headers: async () => new Headers() }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to)
  },
}))
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: () => false,
  workspaceService: { findById: vi.fn() },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {},
}))
vi.mock("@chatbotx.io/connections", () => ({
  connectionService: { connectTargets: vi.fn() },
  failSession: vi.fn(),
}))
vi.mock("@/features/connect-links/lib/link-cookie", () => ({
  readConnectLinkCookie: mocks.readCookie,
  setConnectLinkCookie: mocks.setLinkCookie,
}))
vi.mock("@/features/connect-links/lib/resolve-link-state", () => ({
  resolveConnectLinkStateForBrowser: vi.fn(),
}))
vi.mock("@/features/connect-links/lib/start-link-session", () => ({
  startConnectLinkSession: mocks.startSession,
}))
vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mocks.setBindingCookie,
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
  checkWorkspaceOwnerAccess: vi.fn(async () => null),
}))

const { startConnectLinkAction } = await import(
  "../src/app/connect-link/actions"
)

const start = async () => {
  const form = new FormData()
  form.set("token", TOKEN)
  try {
    await startConnectLinkAction(form)
  } catch (err) {
    if (err instanceof RedirectSignal) {
      return err.to
    }
    throw err
  }
  return
}

describe("startConnectLinkAction", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a new session sets the link cookie and the session's own binding cookie, then goes to the provider", async () => {
    const session = { id: "s1" }
    mocks.startSession.mockResolvedValue({
      redirectTo: "https://provider.example/auth",
      cookie: "link-1.nonce-2",
      browserBinding: { session, secret: "browser-secret" },
    })

    await expect(start()).resolves.toBe("https://provider.example/auth")

    expect(mocks.setLinkCookie).toHaveBeenCalledWith("link-1.nonce-2")
    expect(mocks.setBindingCookie).toHaveBeenCalledWith(
      session,
      "browser-secret",
    )
  })

  test("resuming in the same browser sets no cookie: the first start's cookies are still there", async () => {
    mocks.startSession.mockResolvedValue({
      redirectTo: "https://provider.example/resume",
    })

    await expect(start()).resolves.toBe("https://provider.example/resume")

    expect(mocks.startSession).toHaveBeenCalledWith(TOKEN, "link-1.nonce")
    expect(mocks.setLinkCookie).not.toHaveBeenCalled()
    expect(mocks.setBindingCookie).not.toHaveBeenCalled()
  })

  test("a failed start sets no cookie and returns to the landing page", async () => {
    mocks.startSession.mockRejectedValue(new Error("unavailable"))

    await expect(start()).resolves.toBe(
      `/connect-link/${TOKEN}?error=unavailable`,
    )

    expect(mocks.setBindingCookie).not.toHaveBeenCalled()
  })
})
