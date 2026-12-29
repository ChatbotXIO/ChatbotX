// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  startBundleAttempt: vi.fn(),
  isLimitedByIp: vi.fn(async () => false),
  isLimitedByLink: vi.fn(async () => false),
  setCookie: vi.fn(async () => undefined),
  setBindingCookie: vi.fn(async () => undefined),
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
vi.mock("@/features/connect-links/lib/bundle-rate-limit", async (original) => ({
  ...(await original<
    typeof import("../src/features/connect-links/lib/bundle-rate-limit")
  >()),
  isLimitedByIp: mocks.isLimitedByIp,
  isLimitedByLink: mocks.isLimitedByLink,
}))
vi.mock("@/features/connect-links/lib/link-cookie", () => ({
  readConnectLinkCookie: async () => "cookie",
  setConnectLinkCookie: mocks.setCookie,
}))
vi.mock("@/lib/connect-session-browser-binding", () => ({
  setConnectSessionBindingCookie: mocks.setBindingCookie,
}))
vi.mock("@/features/connect-links/lib/start-bundle-attempt", () => ({
  startBundleAttempt: mocks.startBundleAttempt,
}))

const { startConnectLinkBundleAttemptAction } = await import(
  "../src/app/connect-link/bundle-actions"
)

const TOKEN = `cbx_clb_${"a".repeat(43)}`

const submit = async (fields: Record<string, string> = {}) => {
  const form = new FormData()
  for (const [key, value] of Object.entries({
    token: TOKEN,
    provider: "messenger",
    attemptToken: "0f8fad5b-d9cb-469f-a165-70867728950e",
    ...fields,
  })) {
    form.set(key, value)
  }
  try {
    await startConnectLinkBundleAttemptAction(form)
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
  mocks.isLimitedByIp.mockResolvedValue(false)
  mocks.isLimitedByLink.mockResolvedValue(false)
  mocks.startBundleAttempt.mockResolvedValue({
    kind: "started",
    redirectTo: "https://provider.example/auth",
    cookie: "child-1.nonce",
  })
})

describe("startConnectLinkBundleAttemptAction", () => {
  test("starts the card's channel, binds the browser with the single cookie and goes to the provider", async () => {
    expect(await submit()).toBe("https://provider.example/auth")
    expect(mocks.startBundleAttempt).toHaveBeenCalledWith({
      token: TOKEN,
      provider: "messenger",
      attemptToken: "0f8fad5b-d9cb-469f-a165-70867728950e",
      browserCookie: "cookie",
    })
    expect(mocks.setCookie).toHaveBeenCalledWith("child-1.nonce")
  })

  test("a newly started session puts its own binding secret in this browser's cookie", async () => {
    const session = { id: "s1" }
    mocks.startBundleAttempt.mockResolvedValue({
      kind: "started",
      redirectTo: "https://provider.example/auth",
      cookie: "child-1.nonce",
      browserBinding: { session, secret: "browser-secret" },
    })

    await submit()

    expect(mocks.setBindingCookie).toHaveBeenCalledWith(
      session,
      "browser-secret",
    )
  })

  test("resuming an attempt sets no binding cookie: the first start's is still there", async () => {
    mocks.startBundleAttempt.mockResolvedValue({
      kind: "started",
      redirectTo: "https://provider.example/resume",
    })

    expect(await submit()).toBe("https://provider.example/resume")
    expect(mocks.setCookie).not.toHaveBeenCalled()
    expect(mocks.setBindingCookie).not.toHaveBeenCalled()
  })

  test.each([
    ["a token that is not a standing link's", { token: "cbx_cl_x" }],
    ["a channel that does not exist", { provider: "nope" }],
    ["an attempt token that is too short", { attemptToken: "abc" }],
  ])("%s never reaches the service", async (_name, fields) => {
    expect(await submit(fields)).toBe("/connect-link/unknown")
    expect(mocks.isLimitedByIp).not.toHaveBeenCalled()
    expect(mocks.startBundleAttempt).not.toHaveBeenCalled()
  })

  test("an address over its limit is stopped before the link limit and any lookup", async () => {
    mocks.isLimitedByIp.mockResolvedValue(true)

    expect(await submit()).toBe(`/connect-link/${TOKEN}?error=rateLimited`)
    expect(mocks.isLimitedByLink).not.toHaveBeenCalled()
    expect(mocks.startBundleAttempt).not.toHaveBeenCalled()
  })

  test("a link over its limit is stopped before any lookup", async () => {
    mocks.isLimitedByLink.mockResolvedValue(true)

    expect(await submit()).toBe(`/connect-link/${TOKEN}?error=rateLimited`)
    expect(mocks.startBundleAttempt).not.toHaveBeenCalled()
  })

  test.each([
    "busy",
    "providerUnavailable",
    "startAgain",
    "startFailed",
  ])("a %s result goes back to the link's page with that reason and no cookie", async (reason) => {
    mocks.startBundleAttempt.mockResolvedValue({ kind: "failed", reason })

    expect(await submit()).toBe(`/connect-link/${TOKEN}?error=${reason}`)
    expect(mocks.setCookie).not.toHaveBeenCalled()
  })
})
