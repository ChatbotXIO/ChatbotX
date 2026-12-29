// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByToken: vi.fn(),
  createAttempt: vi.fn(),
  releaseAttempt: vi.fn(async () => false),
  connectable: vi.fn(),
  startSessionForLink: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

class FakeChatbotXException extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  deriveConnectLinkStatus: (link: { status: string }) => link.status,
}))
vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: {
    findByToken: mocks.findByToken,
    createAttempt: mocks.createAttempt,
    releaseAttempt: mocks.releaseAttempt,
  },
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: FakeChatbotXException,
}))
vi.mock("@/lib/log", () => ({
  logger: { warn: mocks.warn, error: mocks.error },
}))
vi.mock("@/features/connect-links/lib/connectable-link-providers", () => ({
  resolveConnectableLinkProviders: mocks.connectable,
}))
vi.mock("@/features/connect-links/lib/start-link-session", () => ({
  startSessionForLink: mocks.startSessionForLink,
}))

const { startBundleAttempt } = await import(
  "../src/features/connect-links/lib/start-bundle-attempt"
)

const input = {
  token: "cbx_clb_bundle",
  provider: "messenger" as const,
  attemptToken: "attempt-token-0001",
  browserCookie: "cookie",
}

const child = (overrides = {}) => ({
  id: "child-1",
  workspaceId: "ws-1",
  provider: "messenger",
  status: "pending",
  ...overrides,
})

const started = {
  redirectTo: "https://provider.example/auth",
  cookie: "c.n",
  browserBinding: { session: { id: "s1" }, secret: "browser-secret" },
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByToken.mockResolvedValue({
    status: "active",
    bundle: { workspaceId: "ws-1", providers: ["messenger", "instagram"] },
  })
  mocks.connectable.mockResolvedValue(["messenger", "instagram"])
  mocks.createAttempt.mockResolvedValue({
    kind: "created",
    link: child(),
    token: "cbx_cl_child",
  })
  mocks.startSessionForLink.mockResolvedValue(started)
})

describe("startBundleAttempt", () => {
  test("mints an attempt for the card's channel and starts it through the one-off link flow", async () => {
    const result = await startBundleAttempt(input)

    expect(result).toEqual({ kind: "started", ...started })
    expect(mocks.createAttempt).toHaveBeenCalledWith({
      token: input.token,
      provider: "messenger",
      attemptToken: input.attemptToken,
    })
    expect(mocks.startSessionForLink).toHaveBeenCalledWith(child(), "cookie")
    expect(mocks.releaseAttempt).not.toHaveBeenCalled()
  })

  test("a double click replays the same attempt and never releases it", async () => {
    mocks.createAttempt.mockResolvedValue({
      kind: "replayed",
      link: child({ status: "in_progress" }),
    })
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("taken", "connectLinkUnavailable"),
    )

    const result = await startBundleAttempt(input)

    // Another browser (or request) is mid-way through: ask to start again, keep its attempt.
    expect(result).toEqual({ kind: "failed", reason: "startAgain" })
    expect(mocks.releaseAttempt).not.toHaveBeenCalled()
  })

  test("an untick that commits between the click and the bind is reported as the channel being gone, not a dead link", async () => {
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("revoked", "connectLinkUnavailable"),
    )
    // The re-read after the failure no longer lists the channel.
    mocks.findByToken
      .mockResolvedValueOnce({
        status: "active",
        bundle: { workspaceId: "ws-1", providers: ["messenger"] },
      })
      .mockResolvedValueOnce({
        status: "active",
        bundle: { workspaceId: "ws-1", providers: ["instagram"] },
      })

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "providerUnavailable",
    })
  })

  test("a link turned off between the click and the bind stays unavailable", async () => {
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("revoked", "connectLinkUnavailable"),
    )
    mocks.findByToken
      .mockResolvedValueOnce({
        status: "active",
        bundle: { workspaceId: "ws-1", providers: ["messenger"] },
      })
      .mockResolvedValueOnce({ status: "turned_off", bundle: {} })

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "unavailable",
    })
  })

  test("a replayed attempt that already finished asks to start again without touching the session", async () => {
    for (const status of ["revoked", "expired", "connected"]) {
      mocks.createAttempt.mockResolvedValue({
        kind: "replayed",
        link: child({ status }),
      })
      expect(await startBundleAttempt(input)).toEqual({
        kind: "failed",
        reason: "startAgain",
      })
    }
    expect(mocks.startSessionForLink).not.toHaveBeenCalled()
    expect(mocks.releaseAttempt).not.toHaveBeenCalled()
  })

  test("a link at its live-attempt cap answers busy", async () => {
    mocks.createAttempt.mockRejectedValue(
      new FakeChatbotXException("busy", "connectLinkBundleBusy"),
    )
    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "busy",
    })
    expect(mocks.startSessionForLink).not.toHaveBeenCalled()
  })

  test("a channel unticked while the page was open is no longer offered", async () => {
    mocks.createAttempt.mockRejectedValue(
      new FakeChatbotXException("gone", "connectLinkBundleProviderUnavailable"),
    )
    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "providerUnavailable",
    })
  })

  test("a channel the link offers but the workspace cannot connect now starts nothing", async () => {
    mocks.connectable.mockResolvedValue(["instagram"])
    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "providerUnavailable",
    })
    expect(mocks.createAttempt).not.toHaveBeenCalled()
  })

  test("a channel that is not on the link starts nothing", async () => {
    expect(await startBundleAttempt({ ...input, provider: "tiktok" })).toEqual({
      kind: "failed",
      reason: "providerUnavailable",
    })
    expect(mocks.createAttempt).not.toHaveBeenCalled()
  })

  test.each([
    "turned_off",
    "expired",
  ])("a %s link starts nothing", async (status) => {
    mocks.findByToken.mockResolvedValue({ status, bundle: {} })
    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "unavailable",
    })
    expect(mocks.createAttempt).not.toHaveBeenCalled()
  })

  test("an unknown token starts nothing", async () => {
    mocks.findByToken.mockResolvedValue(undefined)
    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "unavailable",
    })
  })

  test("when the session cannot be started, the attempt this request created is released with its own token", async () => {
    mocks.startSessionForLink.mockRejectedValue(new Error("provider down"))

    const result = await startBundleAttempt(input)

    expect(result).toEqual({ kind: "failed", reason: "startFailed" })
    expect(mocks.releaseAttempt).toHaveBeenCalledWith({
      linkId: "child-1",
      workspaceId: "ws-1",
      childToken: "cbx_cl_child",
    })
    expect(mocks.error).toHaveBeenCalled()
  })

  test("a creator that lost the bind to a duplicate submit asks to start again, not 'ask for a new link'", async () => {
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("taken", "connectLinkUnavailable"),
    )
    mocks.releaseAttempt.mockResolvedValueOnce(true)

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "startAgain",
    })
  })

  test("a failed release is logged and does not hide the original failure", async () => {
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("unavailable", "connectLinkUnavailable"),
    )
    mocks.releaseAttempt.mockRejectedValueOnce(new Error("db down"))

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "unavailable",
    })
    expect(mocks.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "connect link attempt release failed",
    )
  })

  test("a replay whose session cannot be started leaves the attempt to the request that created it", async () => {
    mocks.createAttempt.mockResolvedValue({
      kind: "replayed",
      link: child(),
    })
    mocks.startSessionForLink.mockRejectedValue(new Error("provider down"))

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "startFailed",
    })
    expect(mocks.releaseAttempt).not.toHaveBeenCalled()
  })
  test.each([
    [
      "the link lookup",
      () => mocks.findByToken.mockRejectedValueOnce(new Error("db down")),
    ],
    [
      "the channel availability lookup",
      () => mocks.connectable.mockRejectedValueOnce(new Error("redis down")),
    ],
  ])("%s failing lands on the retry screen, with nothing minted", async (_name, fail) => {
    fail()

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "startFailed",
    })
    expect(mocks.createAttempt).not.toHaveBeenCalled()
  })

  test("a diagnosis that throws neither skips the release nor replaces the original failure", async () => {
    mocks.startSessionForLink.mockRejectedValue(
      new FakeChatbotXException("revoked", "connectLinkUnavailable"),
    )
    // The first lookup (before the click) works; the re-read after the failure does not.
    mocks.findByToken
      .mockResolvedValueOnce({
        status: "active",
        bundle: { workspaceId: "ws-1", providers: ["messenger"] },
      })
      .mockRejectedValueOnce(new Error("db down"))

    expect(await startBundleAttempt(input)).toEqual({
      kind: "failed",
      reason: "unavailable",
    })
    expect(mocks.releaseAttempt).toHaveBeenCalledTimes(1)
  })
})
