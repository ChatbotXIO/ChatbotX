// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveBundleContinue: vi.fn(),
  findByBrowserCookie: vi.fn(),
  findSession: vi.fn(),
  redirect: vi.fn(),
}))

class RedirectSignal extends Error {
  to: string
  constructor(to: string) {
    super(to)
    this.to = to
  }
}

vi.mock("server-only", () => ({}))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to)
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: vi.fn() },
}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: { findByBrowserCookie: mocks.findByBrowserCookie },
  deriveConnectLinkStatus: () => "in_progress",
}))
vi.mock("@chatbotx.io/business/connect-session", () => ({
  connectSessionService: { findById: mocks.findSession },
}))
vi.mock("@/features/connect-links/lib/link-cookie", () => ({
  readConnectLinkCookie: async () => "cookie",
}))
vi.mock("@/features/connect-links/lib/resolve-bundle-continue", () => ({
  resolveBundleContinue: mocks.resolveBundleContinue,
}))
vi.mock("@/app/connect-link/actions", () => ({
  selectConnectLinkTargetAction: vi.fn(),
}))
vi.mock("@/app/connect/[sessionId]/auto-refresh", () => ({
  ConnectSessionAutoRefresh: () => null,
}))

const { default: ConnectLinkContinuePage } = await import(
  "../src/app/connect-link/continue/page"
)

const LINK_PATH = `/connect-link/cbx_clb_${"f".repeat(43)}`

const render = async (params: Record<string, string> = {}) => {
  try {
    return renderToStaticMarkup(
      await ConnectLinkContinuePage({
        searchParams: Promise.resolve({ link: "child-2", ...params }),
      }),
    )
  } catch (err) {
    if (err instanceof RedirectSignal) {
      return `redirect:${err.to}`
    }
    throw err
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByBrowserCookie.mockResolvedValue({
    id: "child-2",
    workspaceId: "ws-1",
    provider: "messenger",
    bundleId: "b1",
    activeSessionId: "s1",
  })
  mocks.findSession.mockResolvedValue({
    id: "s1",
    workspaceId: "ws-1",
    status: "failed",
  })
})

describe("continue page for an attempt of a standing link", () => {
  test("a connected attempt goes straight back to the link's page", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "connected",
      linkPath: LINK_PATH,
    })
    expect(await render()).toBe(`redirect:${LINK_PATH}`)
  })

  test("a stale tab sees Start again with a way back to the link", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "startAgain",
      linkPath: LINK_PATH,
    })
    const html = await render()
    expect(html).toContain("startAgainTitle")
    expect(html).toContain(`href="${LINK_PATH}"`)
    expect(html).toContain("startAgainButton")
  })

  test("an attempt cancelled by an untick explains it and offers a working Start again", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "providerUnavailable",
      linkPath: LINK_PATH,
    })
    const html = await render()
    expect(html).toContain("errorProviderUnavailable")
    expect(html).toContain(`href="${LINK_PATH}"`)
  })

  test("a browser whose link was replaced is told to ask for a new one, not to go back to the link", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({ kind: "addressGone" })
    const html = await render()
    expect(html).toContain("errorUnavailable")
    expect(html).not.toContain("<a ")
  })

  test("a stale tab of another link keeps the neutral out-of-date text, without a button", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "startAgain",
      linkPath: null,
    })
    const html = await render()
    expect(html).toContain("startAgainDescription")
    expect(html).not.toContain("errorUnavailable")
    expect(html).not.toContain("<a ")
  })

  test.each([
    ["revoked", "revokedTitle"],
    ["expired", "expiredTitle"],
  ])("a link that is %s shows the same page as the one-off link, with no button", async (reason, title) => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "unavailable",
      reason,
    })
    const html = await render()
    expect(html).toContain(title)
    expect(html).not.toContain("<a ")
  })

  test("a failed attempt keeps its own explanation and adds Start again", async () => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "inProgress",
      linkPath: LINK_PATH,
    })
    const html = await render()
    expect(html).toContain("failedTitle")
    expect(html).toContain(`href="${LINK_PATH}"`)
  })

  test.each([
    [{ error: "limitReached" }, "errorLimitReached", "failedTitle"],
    [
      { connect_error: "scope_missing" },
      "scopeMissingDescription",
      "scopeMissingTitle",
    ],
    [{}, "failedDescription", "failedTitle"],
  ])("an attempt ended by a failure %j says why and offers Start again, without reading its (gone) session", async (params, description, title) => {
    mocks.resolveBundleContinue.mockResolvedValue({
      kind: "attemptFailed",
      linkPath: LINK_PATH,
    })
    const html = await render(params)
    expect(html).toContain(title)
    expect(html).toContain(description)
    expect(html).toContain(`href="${LINK_PATH}"`)
    expect(mocks.findSession).not.toHaveBeenCalled()
  })

  describe("the account picker", () => {
    const pickable = (name: string) => ({
      id: `t-${name}`,
      name,
      selectable: true,
    })
    const picking = (targets: object[], bundleId: string | null = "b1") => {
      mocks.findByBrowserCookie.mockResolvedValue({
        id: "child-2",
        workspaceId: "ws-1",
        provider: "messenger",
        bundleId,
        activeSessionId: "s1",
      })
      mocks.findSession.mockResolvedValue({
        id: "s1",
        workspaceId: "ws-1",
        status: "awaiting_selection",
        targets,
      })
    }

    test("every form of a standing link's picker names its attempt, so a stale tab cannot connect into a newer one", async () => {
      picking([pickable("a"), pickable("b")])
      mocks.resolveBundleContinue.mockResolvedValue({
        kind: "inProgress",
        linkPath: LINK_PATH,
      })
      const html = await render()
      expect(html.match(/name="linkId" value="child-2"/g)).toHaveLength(2)
    })

    test("the automatic form for a single account names its attempt too", async () => {
      picking([pickable("only")])
      mocks.resolveBundleContinue.mockResolvedValue({
        kind: "inProgress",
        linkPath: LINK_PATH,
      })
      expect(await render()).toContain('name="linkId" value="child-2"')
    })

    test("a one-off link's picker is unchanged: no attempt id", async () => {
      picking([pickable("a"), pickable("b")], null)
      mocks.resolveBundleContinue.mockResolvedValue({ kind: "legacy" })
      expect(await render()).not.toContain('name="linkId"')
    })

    test("with no account that can be connected, the person still gets the way back to start again", async () => {
      picking([{ id: "t1", name: "taken", selectable: false }])
      mocks.resolveBundleContinue.mockResolvedValue({
        kind: "inProgress",
        linkPath: LINK_PATH,
      })
      const html = await render()
      expect(html).toContain("noSelectableTarget")
      expect(html).toContain(`href="${LINK_PATH}"`)
    })

    test("a one-off link with no account that can be connected gets no button", async () => {
      picking([{ id: "t1", name: "taken", selectable: false }], null)
      mocks.resolveBundleContinue.mockResolvedValue({ kind: "legacy" })
      const html = await render()
      expect(html).toContain("noSelectableTarget")
      expect(html).not.toContain("<a ")
    })
  })
})
