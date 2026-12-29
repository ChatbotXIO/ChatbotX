// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByBrowserCookie: vi.fn(),
  findAttemptByBrowserCookie: vi.fn(),
  isAttemptOfBundle: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business/connect-link", () => ({
  connectLinkService: { findByBrowserCookie: mocks.findByBrowserCookie },
  deriveConnectLinkStatus: (link: { status: string }) => link.status,
}))
vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: {
    findAttemptByBrowserCookie: mocks.findAttemptByBrowserCookie,
    isAttemptOfBundle: mocks.isAttemptOfBundle,
  },
}))

const { resolveBundleContinue } = await import(
  "../src/features/connect-links/lib/resolve-bundle-continue"
)

const BUNDLE_TOKEN = `cbx_clb_${"d".repeat(43)}`
const LINK_PATH = `/connect-link/${BUNDLE_TOKEN}`

const child = (overrides = {}) => ({
  id: "child-2",
  workspaceId: "ws-1",
  bundleId: "b1",
  provider: "messenger",
  status: "in_progress",
  ...overrides,
})

const attempt = (
  overrides: {
    child?: object
    status?: string
    linkToken?: string | null
    providers?: string[]
  } = {},
) => ({
  child: child(overrides.child),
  bundle: {
    id: "b1",
    workspaceId: "ws-1",
    providers: overrides.providers ?? ["messenger", "instagram"],
  },
  status: overrides.status ?? "active",
  linkToken:
    overrides.linkToken === undefined ? BUNDLE_TOKEN : overrides.linkToken,
})

const resolve = (returnedLinkId = "child-2") =>
  resolveBundleContinue({ cookie: "c", returnedLinkId })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findAttemptByBrowserCookie.mockResolvedValue(attempt())
  mocks.findByBrowserCookie.mockResolvedValue(undefined)
  mocks.isAttemptOfBundle.mockResolvedValue(true)
})

describe("resolveBundleContinue", () => {
  test("a return without an attempt id is the one-off link flow, untouched", async () => {
    expect(
      await resolveBundleContinue({ cookie: "c", returnedLinkId: undefined }),
    ).toEqual({ kind: "legacy" })
    expect(mocks.findAttemptByBrowserCookie).not.toHaveBeenCalled()
  })

  test("a cookie of a one-off link is the one-off link flow", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(undefined)
    mocks.findByBrowserCookie.mockResolvedValue(child({ bundleId: null }))
    expect(await resolve()).toEqual({ kind: "legacy" })
  })

  test("the attempt this browser started, in progress, continues with a way back", async () => {
    expect(await resolve()).toEqual({ kind: "inProgress", linkPath: LINK_PATH })
  })

  test("the address is the one read together with the cookie's attempt, never one looked up afterwards", async () => {
    await resolve("someone-else")
    expect(mocks.findAttemptByBrowserCookie).toHaveBeenCalledTimes(1)
    expect(mocks.findAttemptByBrowserCookie).toHaveBeenCalledWith("c")
  })

  test("a connected attempt goes back to the link's page", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(
      attempt({ child: { status: "connected" } }),
    )
    expect(await resolve()).toEqual({ kind: "connected", linkPath: LINK_PATH })
  })

  test("a tab left over from an older attempt of the same link is stale: the cookie belongs to a newer one", async () => {
    expect(await resolve("child-1")).toEqual({
      kind: "startAgain",
      linkPath: LINK_PATH,
    })
    expect(mocks.isAttemptOfBundle).toHaveBeenCalledWith({
      linkId: "child-1",
      bundleId: "b1",
    })
  })

  test("a stale tab of another link is not sent to the link in the cookie", async () => {
    mocks.isAttemptOfBundle.mockResolvedValue(false)
    expect(await resolve("child-1")).toEqual({
      kind: "startAgain",
      linkPath: null,
    })
  })

  test("an attempt cancelled because its channel was unticked says so and points to the current link", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(
      attempt({ child: { status: "revoked", provider: "tiktok" } }),
    )
    expect(await resolve()).toEqual({
      kind: "providerUnavailable",
      linkPath: LINK_PATH,
    })
  })

  test("an attempt that was ended after a failure (its channel is still on the link) shows the failure and offers a fresh start", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(
      attempt({ child: { status: "revoked" } }),
    )
    expect(await resolve()).toEqual({
      kind: "attemptFailed",
      linkPath: LINK_PATH,
    })
  })

  test("an expired attempt asks to start again", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(
      attempt({ child: { status: "expired" } }),
    )
    expect(await resolve()).toMatchObject({ kind: "startAgain" })
  })

  test("a cookie that matches no attempt (a new address was issued, or it is too old) has no address to give", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(undefined)
    expect(await resolve()).toEqual({ kind: "addressGone" })
  })

  test("a bundle attempt whose cookie no longer matches is not mistaken for a one-off link", async () => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(undefined)
    mocks.findByBrowserCookie.mockResolvedValue(child())
    expect(await resolve()).toEqual({ kind: "addressGone" })
  })

  test.each([
    ["turned_off", "revoked"],
    ["expired", "expired"],
  ])("a link that is %s shows its own terminal page, whatever the attempt was", async (status, reason) => {
    mocks.findAttemptByBrowserCookie.mockResolvedValue(
      attempt({ status, linkToken: null, child: { status: "revoked" } }),
    )
    expect(await resolve()).toEqual({ kind: "unavailable", reason })
  })
})
