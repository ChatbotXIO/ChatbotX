// @vitest-environment node

import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const OPENED_BEACON = "opened-beacon-marker"

const mocks = vi.hoisted(() => ({
  findByToken: vi.fn(),
  summarizeAccounts: vi.fn(),
  findWorkspace: vi.fn(),
  connectable: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: {
    findByToken: mocks.findByToken,
    summarizeAccounts: mocks.summarizeAccounts,
  },
}))
vi.mock("@chatbotx.io/connections", () => ({
  toChannelType: (provider: string) =>
    provider === "instagramFacebook" ? "instagram" : provider,
}))
vi.mock("@/features/connect-links/lib/connectable-link-providers", () => ({
  resolveConnectableLinkProviders: mocks.connectable,
}))
vi.mock(
  "@/features/connect-links/components/connect-link-opened-beacon",
  () => ({ ConnectLinkOpenedBeacon: () => OPENED_BEACON }),
)
vi.mock("@/app/connect-link/bundle-actions", () => ({
  startConnectLinkBundleAttemptAction: vi.fn(),
}))

const { ConnectLinkBundlePage } = await import(
  "../src/features/connect-links/components/connect-link-bundle-page"
)

const TOKEN = `cbx_clb_${"c".repeat(43)}`

const view = (overrides: Record<string, unknown> = {}) => ({
  status: "active",
  bundle: {
    id: "b1",
    workspaceId: "ws-1",
    providers: ["messenger", "instagramFacebook", "tiktok"],
  },
  ...overrides,
})

const summary = (provider: string, names: string[], total = names.length) => ({
  provider,
  total,
  newest: names.map((displayName, index) => ({
    id: `${provider}-${index}`,
    displayName,
  })),
})

const render = async (error?: string) =>
  renderToStaticMarkup(await ConnectLinkBundlePage({ token: TOKEN, error }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findByToken.mockResolvedValue(view())
  mocks.findWorkspace.mockResolvedValue({ name: "Banana Agency" })
  mocks.connectable.mockResolvedValue([
    "messenger",
    "instagramFacebook",
    "tiktok",
  ])
  mocks.summarizeAccounts.mockResolvedValue([])
})

describe("connect link bundle page", () => {
  test("an active link shows one card per offered channel, each with Connect", async () => {
    const html = await render()

    expect(html).toContain("title")
    expect(html.match(/name="provider"/g)).toHaveLength(3)
    for (const provider of ["messenger", "instagramFacebook", "tiktok"]) {
      expect(html).toContain(`value="${provider}"`)
    }
    expect(html).not.toContain("addAnother")
    expect(html).toContain("providerInstagramFacebook")
    expect(html).toContain(OPENED_BEACON)
  })

  test("every card carries its own attempt token, so a double click is one attempt", async () => {
    const html = await render()
    const tokens = [...html.matchAll(/name="attemptToken" value="([^"]+)"/g)]

    expect(tokens).toHaveLength(3)
    expect(new Set(tokens.map((match) => match[1])).size).toBe(3)
  })

  test("a channel the workspace cannot connect now, or that was unticked, has no card", async () => {
    mocks.connectable.mockResolvedValue(["messenger", "tiktok"])
    mocks.findByToken.mockResolvedValue(
      view({
        bundle: {
          id: "b1",
          workspaceId: "ws-1",
          providers: ["messenger", "instagramFacebook"],
        },
      }),
    )

    const html = await render()

    expect(html.match(/name="provider"/g)).toHaveLength(1)
    expect(html).toContain('value="messenger"')
    expect(html).not.toContain('value="tiktok"')
    expect(html).not.toContain('value="instagramFacebook"')
  })

  test("a connected channel shows Connected, masked chips and Add another; other cards stay Connect", async () => {
    mocks.summarizeAccounts.mockResolvedValue([
      summary("messenger", ["👨‍👩‍👧 Family Shop 王小明", "Klee Studio"]),
    ])

    const html = await render()

    expect(html).toContain("addAnother")
    expect(html.match(/>connect</g)).toHaveLength(2)
    expect(html).toContain("Kl•••o")
    expect(html).toContain("👨‍👩‍👧 •••明")
    expect(html).not.toContain("Klee Studio")
    expect(html).not.toContain("Family Shop")
  })

  test("accounts of a channel that is not offered are not shown", async () => {
    mocks.summarizeAccounts.mockResolvedValue([
      summary("zalo", ["Zalo Shop Account"]),
    ])

    const html = await render()

    expect(html).not.toContain("Za•••t")
    expect(html).not.toContain("addAnother")
  })

  test("the overflow counts every live account of the channel, not only the ones read", async () => {
    // 8 newest shown out of 250 connected.
    mocks.summarizeAccounts.mockResolvedValue([
      summary(
        "tiktok",
        Array.from({ length: 8 }, (_, index) => `Shop number ${index}`),
        250,
      ),
    ])

    const html = await render()

    expect(html.match(/Sh•••/g)).toHaveLength(8)
    expect(html).toContain("moreAccounts:{&quot;count&quot;:242}")
  })

  test("a link with no connectable channel says so instead of showing empty cards", async () => {
    mocks.connectable.mockResolvedValue([])
    const html = await render()
    expect(html).toContain("nothingToConnectTitle")
    expect(html).not.toContain('name="provider"')
    expect(html).toContain(OPENED_BEACON)
  })

  test.each([
    ["turned_off", "revokedTitle"],
    ["expired", "expiredTitle"],
  ])("a %s link shows the terminal page and no card", async (status, title) => {
    mocks.findByToken.mockResolvedValue(view({ status }))
    const html = await render()
    expect(html).toContain(title)
    expect(html).not.toContain('name="provider"')
    // No beacon: the server would refuse it.
    expect(html).not.toContain(OPENED_BEACON)
    expect(mocks.summarizeAccounts).not.toHaveBeenCalled()
  })

  test("an unknown token shows the invalid page", async () => {
    mocks.findByToken.mockResolvedValue(undefined)
    expect(await render()).toContain("invalidTitle")
  })

  test.each([
    ["providerUnavailable", "errorProviderUnavailable"],
    ["busy", "errorBusy"],
    ["rateLimited", "errorRateLimited"],
    ["startAgain", "errorStartAgain"],
  ])("the %s outcome of a Connect click is announced", async (error, key) => {
    const html = await render(error)
    expect(html).toContain('role="alert"')
    expect(html).toContain(key)
  })

  test.each([
    "<script>",
    "constructor",
    "__proto__",
    "toString",
  ])("an error code that is not one of ours (%s) shows no alert and does not crash", async (error) => {
    expect(await render(error)).not.toContain('role="alert"')
  })

  test("each button is described by its channel's name, so the buttons are told apart", async () => {
    const html = await render()
    const buttons = [...html.matchAll(/aria-describedby="([^"]+)"/g)]

    expect(buttons).toHaveLength(3)
    for (const [, id] of buttons) {
      expect(html).toContain(`id="${id}"`)
    }
  })
})
