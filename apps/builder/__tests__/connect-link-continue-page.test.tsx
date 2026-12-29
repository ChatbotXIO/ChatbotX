// @vitest-environment node

import type { ConnectSessionTarget } from "@chatbotx.io/database/partials"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByBrowserCookie: vi.fn(),
  findSession: vi.fn(),
  readCookie: vi.fn(async () => "cookie"),
}))

vi.mock("server-only", () => ({}))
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
vi.mock("@/features/connect-links/lib/resolve-bundle-continue", () => ({
  resolveBundleContinue: async () => ({ kind: "legacy" }),
}))
vi.mock("@/features/connect-links/lib/link-cookie", () => ({
  readConnectLinkCookie: mocks.readCookie,
}))
vi.mock("@/app/connect-link/actions", () => ({
  selectConnectLinkTargetAction: vi.fn(),
}))
vi.mock("@/app/connect/[sessionId]/auto-refresh", () => ({
  ConnectSessionAutoRefresh: () => null,
}))

// The real resolver runs: the page must see what the session holds.
const { default: ConnectLinkContinuePage } = await import(
  "../src/app/connect-link/continue/page"
)

const link = {
  id: "link-1",
  workspaceId: "ws-1",
  provider: "tiktok",
  activeSessionId: "s1",
}

const withTargets = (targets: ConnectSessionTarget[]) => {
  mocks.findByBrowserCookie.mockResolvedValue(link)
  mocks.findSession.mockResolvedValue({
    id: "s1",
    workspaceId: "ws-1",
    status: "awaiting_selection",
    targets,
  })
}

const render = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await ConnectLinkContinuePage({
      searchParams: Promise.resolve(searchParams),
    }),
  )

beforeEach(() => {
  vi.clearAllMocks()
})

describe("connect-link continue page", () => {
  test("an account held by another workspace is shown greyed out with its reason", async () => {
    withTargets([
      {
        id: "open-1",
        name: "Shop TikTok",
        selectable: false,
        alreadyConnected: "other_workspace",
      },
    ])
    const html = await render()
    expect(html).toContain("Shop TikTok")
    expect(html).toContain("targetConnectedElsewhere")
    expect(html).toContain("noSelectableTarget")
    expect(html).toContain('aria-disabled="true"')
    expect(html).not.toContain('name="targetId"')
  })

  test("blocked accounts get their own reason next to a selectable one", async () => {
    withTargets([
      {
        id: "a",
        name: "Here",
        selectable: false,
        alreadyConnected: "this_workspace",
      },
      {
        id: "b",
        name: "Broken",
        selectable: false,
        disabledReason: "missingAccessToken",
      },
      { id: "c", name: "Free", selectable: true },
      { id: "d", name: "Free 2", selectable: true },
    ])
    const html = await render()
    expect(html).toContain("targetConnectedHere")
    expect(html).toContain("targetUnavailable")
    expect(html).not.toContain("noSelectableTarget")
    expect(html.match(/name="targetId"/g)).toHaveLength(2)
  })

  test("a single selectable account is connected without the picker", async () => {
    withTargets([
      {
        id: "x",
        name: "Taken",
        selectable: false,
        alreadyConnected: "other_workspace",
      },
      { id: "open-1", name: "Shop TikTok", selectable: true },
    ])
    const html = await render()
    expect(html).toContain("autoConnectDescription")
    expect(html).toContain('value="open-1"')
    expect(html).not.toContain("Taken")
  })

  test("after a failed attempt the single account waits for a manual retry", async () => {
    withTargets([{ id: "open-1", name: "Shop TikTok", selectable: true }])
    const html = await render({ error: "providerRejected" })
    expect(html).toContain("pickTitle")
    expect(html).toContain("errorProviderRejected")
    expect(html).not.toContain("autoConnectDescription")
  })
})
