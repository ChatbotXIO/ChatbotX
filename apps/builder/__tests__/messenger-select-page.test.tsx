// @vitest-environment node

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { isValidElement, type ReactNode } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockGetCurrentUserId,
  mockHeaders,
  mockRedirect,
  mockResolveConnectSessionForSelect,
  mockSanitizeReferer,
  mockSelectPage,
} = vi.hoisted(() => ({
  mockGetCurrentUserId: vi.fn(),
  mockHeaders: vi.fn(async () => new Headers()),
  mockRedirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`)
  }),
  mockResolveConnectSessionForSelect: vi.fn(),
  mockSanitizeReferer: vi.fn(async (referer: string) => referer),
  mockSelectPage: vi.fn(() => null),
}))

vi.mock("@chatbotx.io/integration-ahachat", () => ({
  isAhachatConfigured: () => true,
}))

/** The page wraps the picker in the AhaChat availability provider: tests look at the picker inside. */
const unwrapAvailability = (node: ReactNode): ReactNode =>
  isValidElement<{ children: ReactNode }>(node) ? node.props.children : node

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}))

vi.mock("next-intl/server", () => ({
  // Echoes the key back so assertions never depend on the English copy.
  getTranslations: async () => (key: string) => key,
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserId: mockGetCurrentUserId,
}))

vi.mock("@/features/channel-connect/lib/resolve-connect-session", () => ({
  resolveConnectSessionForSelect: mockResolveConnectSessionForSelect,
}))

vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("next/headers", () => ({
  headers: mockHeaders,
}))

vi.mock("@/lib/oauth-referer", () => ({
  sanitizeReferer: mockSanitizeReferer,
}))

vi.mock("@/features/inboxes/components/inbox-icon", () => ({
  InboxIcon: () => null,
}))

vi.mock("@/features/integration-messenger/components/select-account", () => ({
  SelectPage: mockSelectPage,
}))

const { default: MessengerSelectPage } = await import(
  "../src/app/(no-sidebar)/channels/messenger/select/page"
)

type SelectPageElementProps = {
  items: Array<{
    id: string
    disabled?: boolean
    disabledReason?: string
    secondary?: string
  }>
  sessionId: string
  workspaceId: string
}

const pageArgs = {
  searchParams: Promise.resolve({ session: "session-1" }),
}

const connectableTarget = {
  id: "page-connectable",
  name: "Connectable Page",
  selectable: true,
}

const alreadyConnectedTarget = {
  id: "page-connected",
  name: "Connected Page",
  selectable: false,
  alreadyConnected: "other_workspace" as const,
}

const insufficientPermissionsTarget = {
  id: "page-no-admin",
  name: "No Admin Page",
  selectable: false,
  disabledReason: "insufficientPermissions",
}

const missingAccessTokenTarget = {
  id: "page-no-token",
  name: "No Token Page",
  selectable: false,
  disabledReason: "missingAccessToken",
}

const unknownReasonTarget = {
  id: "page-unknown",
  name: "Unknown Reason Page",
  selectable: false,
  disabledReason: "somethingNewFromAnotherBuild",
}

const renderItems = async () => {
  const element = unwrapAvailability(await MessengerSelectPage(pageArgs))
  if (!isValidElement<SelectPageElementProps>(element)) {
    throw new Error("MessengerSelectPage did not return a valid element")
  }
  return element.props.items
}

describe("MessengerSelectPage", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCurrentUserId.mockResolvedValue("user-1")
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: {
        targets: [alreadyConnectedTarget, connectableTarget],
      },
      workspace: { id: "ws-1" },
    })
  })

  test("passes session targets through as picker items, ranked selectable first then already-connected", async () => {
    const element = unwrapAvailability(await MessengerSelectPage(pageArgs))

    expect(isValidElement<SelectPageElementProps>(element)).toBe(true)
    if (!isValidElement<SelectPageElementProps>(element)) {
      throw new Error("MessengerSelectPage did not return a valid element")
    }

    expect(mockResolveConnectSessionForSelect).toHaveBeenCalledWith({
      userId: "user-1",
      sessionId: "session-1",
      expectedProvider: "messenger",
    })
    expect(element.props.sessionId).toBe("session-1")
    expect(element.props.workspaceId).toBe("ws-1")
    expect(element.props.items).toEqual([
      expect.objectContaining({
        id: "page-connectable",
        disabled: false,
      }),
      expect.objectContaining({
        id: "page-connected",
        disabled: true,
        disabledReason: "messenger.selectPage.alreadyConnectedNote",
      }),
    ])
  })

  test.each([
    ["a Facebook login session", undefined, true],
    [
      "a pasted-token (System User) session",
      { kind: "messengerSystemUserToken" },
      false,
    ],
  ])("offers adding more Pages only for %s", async (_name, requestContext, canAddMorePages) => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: { targets: [connectableTarget], requestContext },
      workspace: { id: "ws-1" },
    })
    const element = unwrapAvailability(await MessengerSelectPage(pageArgs))
    if (!isValidElement<{ canAddMorePages: boolean }>(element)) {
      throw new Error("MessengerSelectPage did not return a valid element")
    }

    expect(element.props.canAddMorePages).toBe(canAddMorePages)
  })

  test("ranks selectable first, unavailable second and already connected last, keeping order within a rank", async () => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: {
        targets: [
          alreadyConnectedTarget,
          insufficientPermissionsTarget,
          connectableTarget,
          missingAccessTokenTarget,
        ],
      },
      workspace: { id: "ws-1" },
    })

    const items = await renderItems()

    expect(items.map((item) => item.id)).toEqual([
      "page-connectable",
      "page-no-admin",
      "page-no-token",
      "page-connected",
    ])
  })

  test("translates each machine disabledReason into its own label", async () => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: {
        targets: [insufficientPermissionsTarget, missingAccessTokenTarget],
      },
      workspace: { id: "ws-1" },
    })

    const items = await renderItems()

    expect(items).toEqual([
      expect.objectContaining({
        id: "page-no-admin",
        disabled: true,
        disabledReason:
          "messenger.selectPage.unavailableInsufficientPermissions",
      }),
      expect.objectContaining({
        id: "page-no-token",
        disabled: true,
        disabledReason: "messenger.selectPage.unavailableMissingAccessToken",
      }),
    ])
  })

  test("falls back to the generic unavailable label for an unknown disabledReason", async () => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: { targets: [unknownReasonTarget] },
      workspace: { id: "ws-1" },
    })

    const items = await renderItems()

    expect(items).toEqual([
      expect.objectContaining({
        id: "page-unknown",
        disabled: true,
        disabledReason: "messenger.selectPage.unavailableGeneric",
      }),
    ])
  })

  test("lets already connected win over an unavailable reason", async () => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: {
        targets: [
          {
            ...alreadyConnectedTarget,
            disabledReason: "insufficientPermissions",
          },
        ],
      },
      workspace: { id: "ws-1" },
    })

    const items = await renderItems()

    expect(items[0]?.disabledReason).toBe(
      "messenger.selectPage.alreadyConnectedNote",
    )
  })

  test("renders an empty picker when the session has no targets", async () => {
    mockResolveConnectSessionForSelect.mockResolvedValue({
      session: { targets: [] },
      workspace: { id: "ws-1" },
    })

    const element = unwrapAvailability(await MessengerSelectPage(pageArgs))

    if (!isValidElement<SelectPageElementProps>(element)) {
      throw new Error("MessengerSelectPage did not return a valid element")
    }

    expect(mockRedirect).not.toHaveBeenCalled()
    expect(element.props.items).toEqual([])
  })

  test("uses the page id as the secondary line", async () => {
    const element = unwrapAvailability(await MessengerSelectPage(pageArgs))

    if (!isValidElement<SelectPageElementProps>(element)) {
      throw new Error("MessengerSelectPage did not return a valid element")
    }

    const connectable = element.props.items.find(
      (item) => item.id === "page-connectable",
    )
    expect(connectable?.secondary).toBe("page-connectable")
  })

  test("redirects to channel creation when the session id is missing", async () => {
    await expect(
      MessengerSelectPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("redirect:/channels/create")

    expect(mockGetCurrentUserId).not.toHaveBeenCalled()
    expect(mockResolveConnectSessionForSelect).not.toHaveBeenCalled()
  })

  test("redirects to channel creation when the user is not authenticated", async () => {
    mockGetCurrentUserId.mockResolvedValue(null)

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      "redirect:/channels/create",
    )

    expect(mockResolveConnectSessionForSelect).not.toHaveBeenCalled()
  })

  test("redirects to channel creation with the mapped error code when resolveConnectSessionForSelect throws a known session exception (regression: an expired/invalid session previously 500'd this page instead of redirecting)", async () => {
    mockResolveConnectSessionForSelect.mockRejectedValue(
      new ChatbotXException("expired", "connectSessionExpired"),
    )

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      "redirect:/channels/create?error=sessionExpired",
    )
  })

  test("keeps the workspace the connect started in, so a retry never tries to create a new workspace", async () => {
    const error = new ChatbotXException("expired", "connectSessionExpired")
    error.data = { workspaceId: "ws-9", failureCode: "no_candidates" }
    mockResolveConnectSessionForSelect.mockRejectedValue(error)

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      "redirect:/channels/create?workspaceId=ws-9&error=noPages",
    )
  })

  test("rethrows an unexpected (non-session) error instead of redirecting", async () => {
    mockResolveConnectSessionForSelect.mockRejectedValue(new Error("db blip"))

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow("db blip")
  })

  test("never redirects back to the session's stored returnUrl when the user cancelled the OAuth dialog — falls back to the request's referer instead (regression: the stored returnUrl is always this select page's own URL, set by start-channel-connect.ts so a SUCCESSFUL connect's callback knows where to send the user; following it on cancellation instead bounced the request right back into this same cancelled-session check, an infinite redirect loop on the ordinary 'user clicked Cancel' path)", async () => {
    const cancelled = new ChatbotXException(
      "cancelled",
      "connectSessionCancelled",
    )
    cancelled.data = {
      returnUrl: "/channels/messenger/select?session=session-1",
    }
    mockResolveConnectSessionForSelect.mockRejectedValue(cancelled)
    const referer = "https://app.test/space/ws-1/settings/channels"
    mockHeaders.mockResolvedValue(new Headers({ referer }))
    mockSanitizeReferer.mockResolvedValue(referer)

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      `redirect:${referer}`,
    )
    expect(mockSanitizeReferer).toHaveBeenCalledWith(referer)
  })

  test("falls back to the request's (sanitized) referer when a cancelled session has no stored returnUrl", async () => {
    mockResolveConnectSessionForSelect.mockRejectedValue(
      new ChatbotXException("cancelled", "connectSessionCancelled"),
    )
    const referer = "https://app.test/channels/create?workspaceId=ws-1"
    mockHeaders.mockResolvedValue(new Headers({ referer }))
    mockSanitizeReferer.mockResolvedValue(referer)

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      `redirect:${referer}`,
    )
    expect(mockSanitizeReferer).toHaveBeenCalledWith(referer)
  })

  test("falls back to channel creation when a cancelled session has no stored returnUrl and the request carries no referer", async () => {
    mockResolveConnectSessionForSelect.mockRejectedValue(
      new ChatbotXException("cancelled", "connectSessionCancelled"),
    )
    mockHeaders.mockResolvedValue(new Headers())

    await expect(MessengerSelectPage(pageArgs)).rejects.toThrow(
      "redirect:/channels/create",
    )
    expect(mockSanitizeReferer).not.toHaveBeenCalled()
  })
})
