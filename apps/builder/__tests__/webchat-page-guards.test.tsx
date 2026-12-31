// @vitest-environment node

import { isValidElement } from "react"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockCreateWebchatAccessToken,
  mockFindFirst,
  mockGetDomainFromHeader,
  mockHeaders,
  mockIsCommunity,
  mockResolveFreezeReason,
  mockWorkspaceFind,
} = vi.hoisted(() => ({
  mockCreateWebchatAccessToken: vi.fn().mockResolvedValue("access-token"),
  mockFindFirst: vi.fn(),
  mockGetDomainFromHeader: vi.fn(),
  mockHeaders: vi.fn(),
  mockIsCommunity: vi.fn(() => false),
  mockResolveFreezeReason: vi.fn(),
  mockWorkspaceFind: vi.fn(),
}))

vi.mock("@/env", () => ({
  isCommunity: mockIsCommunity,
}))

vi.mock("next/headers", () => ({
  headers: mockHeaders,
}))

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
  // Throws like the real one: a mock that returns would let the page go on
  // and sign a token.
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`)
  }),
}))

vi.mock("@chatbotx.io/business", () => ({
  resolveWorkspaceFreezeReasonById: mockResolveFreezeReason,
  integrationWebchatService: { findByIdForWorkspaceOrNull: mockFindFirst },
  workspaceService: { find: mockWorkspaceFind },
}))

vi.mock("@/lib/domain", () => ({
  getDomainFromHeader: mockGetDomainFromHeader,
}))

vi.mock("@/features/tenant/utils", () => ({
  getTenantSettings: vi.fn().mockResolvedValue({
    appUrl: "https://app.chatbotx.io",
    storageUrl: "https://storage.example.com/",
  }),
}))

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn((namespace?: string) => {
    const messages: Record<string, string> = {
      "webchat.chatUnavailable": "This chat is currently unavailable.",
      "webchat.unauthorizedDomain.title": "Webchat unavailable",
      "webchat.unauthorizedDomain.description":
        "This website is not authorized to load this chat widget.",
    }

    return Promise.resolve(
      (key: string) => messages[namespace ? `${namespace}.${key}` : key] ?? key,
    )
  }),
}))

vi.mock("@/features/integration-webchat/lib/guest-conversation-id", () => ({
  createGuestConversationId: vi.fn(() => "workspace-1:guest-1"),
}))

vi.mock("@/features/integration-webchat/lib/webchat-access-token", () => ({
  createWebchatAccessToken: mockCreateWebchatAccessToken,
}))

vi.mock(
  "@/features/integration-webchat/providers/store/guest-session-provider",
  () => ({
    GuestSessionStoreProvider: (props: unknown) => ({
      type: "GuestSessionStoreProvider",
      props,
    }),
  }),
)

vi.mock(
  "@/features/integration-webchat/providers/store/lib/webchat-client-config",
  () => ({
    toWebchatClientConfig: vi.fn((webchat) => webchat),
  }),
)

vi.mock("@/features/integration-webchat/webchat-wrapper", () => ({
  WebchatWrapper: (props: unknown) => ({ type: "WebchatWrapper", props }),
}))

const { default: WebchatPage } = await import(
  "../src/app/(no-sidebar)/webchat/page"
)

const { default: WebchatUnavailablePage } = await import(
  "../src/app/(no-sidebar)/webchat/unavailable/page"
)

const REFUSAL_REDIRECT = /^redirect:\/webchat\/unavailable$/

const targetWebchat = {
  id: "2",
  workspaceId: "1",
  authorizedDomains: ["allowed.example"],
}

const searchParams = {
  workspaceId: "1",
  webchatId: "2",
}

const setReferer = (referer: string | null, secFetchDest?: string) => {
  mockHeaders.mockResolvedValue({
    get: vi.fn((name: string) => {
      if (name === "referer") {
        return referer
      }
      return name === "sec-fetch-dest" ? (secFetchDest ?? null) : null
    }),
  })
}

const expectRefused = async (urlParams: Record<string, string> = {}) => {
  await expect(
    WebchatPage({
      searchParams: Promise.resolve({ ...searchParams, ...urlParams }),
    }),
  ).rejects.toThrow(REFUSAL_REDIRECT)
  expect(mockCreateWebchatAccessToken).not.toHaveBeenCalled()
}

describe("WebchatPage", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockIsCommunity.mockReturnValue(false)
    mockFindFirst.mockResolvedValue(targetWebchat)
    mockWorkspaceFind.mockResolvedValue({ scheduledDeletionAt: null })
    mockResolveFreezeReason.mockResolvedValue({ freezeReason: null })
    mockGetDomainFromHeader.mockResolvedValue("app.chatbotx.io")
  })

  test("renders the chat for a direct open with no referer, even with authorizedDomains configured", async () => {
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect(isValidElement(element)).toBe(true)
    expect((element as { type: { name: string } }).type.name).toBe(
      "GuestSessionStoreProvider",
    )
  })

  test.each([
    "iframe",
    "frame",
    "object",
    "embed",
  ])("refuses a referer-less %s when authorizedDomains is configured", async (destination) => {
    setReferer(null, destination)

    await expectRefused()
  })

  test.each(
    ["iframe", "frame", "object", "embed"].flatMap((destination) => [
      { destination, authorizedDomains: ["allowed.example"] },
      { destination, authorizedDomains: [] },
    ]),
  )("refuses an $destination load from a site outside authorizedDomains $authorizedDomains", async ({
    destination,
    authorizedDomains,
  }) => {
    mockFindFirst.mockResolvedValue({ ...targetWebchat, authorizedDomains })
    setReferer("https://attacker.test/", destination)

    await expectRefused({ parentOrigin: "https://allowed.example" })
  })

  test.each(
    ["iframe", "frame", "object", "embed"].flatMap((destination) => [
      { destination, urlParams: { parentOrigin: "https://unlisted.example" } },
      { destination, urlParams: { domain: "unlisted.example" } },
    ]),
  )("refuses an $destination reload, sent with our own referer, whose URL names an unlisted website: $urlParams", async ({
    destination,
    urlParams,
  }) => {
    setReferer(
      "https://app.chatbotx.io/webchat?workspaceId=1&webchatId=2",
      destination,
    )

    await expectRefused(urlParams)
  })

  // `router.refresh()` is a fetch, so it is not labelled as a framed load. The
  // open chat keeps its first token, so refusing here would close a working chat.
  test("keeps the chat on a soft refresh with our own referer when the URL names an unlisted website", async () => {
    setReferer(
      "https://app.chatbotx.io/webchat?workspaceId=1&webchatId=2",
      "empty",
    )

    const element = await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        domain: "unlisted.example",
        parentOrigin: "https://unlisted.example",
      }),
    })

    expect((element as { type: { name: string } }).type.name).toBe(
      "GuestSessionStoreProvider",
    )
  })

  test.each([
    { name: "a restricted webchat", authorizedDomains: ["allowed.example"] },
    { name: "a webchat with an empty list", authorizedDomains: [] },
  ])("opens $name as its own page from a link on an unlisted site, with no origin in the token", async ({
    authorizedDomains,
  }) => {
    mockFindFirst.mockResolvedValue({ ...targetWebchat, authorizedDomains })
    setReferer("https://unlisted.example/", "document")

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect((element as { type: { name: string } }).type.name).toBe(
      "GuestSessionStoreProvider",
    )
    expect(mockCreateWebchatAccessToken).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: null }),
    )
  })

  test.each([
    {
      name: "an in-app navigation",
      referer: "https://app.chatbotx.io/space/1",
      destination: "empty",
      urlParams: {},
      signedOrigin: "https://app.chatbotx.io/space/1",
    },
    {
      name: "an allowed iframe",
      referer: "https://allowed.example/",
      destination: "iframe",
      urlParams: { parentOrigin: "https://other.example" },
      signedOrigin: "https://allowed.example/",
    },
    {
      name: "a first-party iframe that names its parent",
      referer: "https://app.chatbotx.io/webchat",
      destination: "iframe",
      urlParams: { parentOrigin: "https://allowed.example" },
      signedOrigin: "https://allowed.example",
    },
    {
      name: "the bot simulator's iframe on the app host",
      referer: "https://app.chatbotx.io/bs/1/2",
      destination: "iframe",
      urlParams: {
        domain: "app.chatbotx.io",
        parentOrigin: "https://app.chatbotx.io",
      },
      signedOrigin: "https://app.chatbotx.io",
    },
    {
      name: "a top-level open",
      referer: "https://app.chatbotx.io/space/1",
      destination: "document",
      urlParams: {
        domain: "unlisted.example",
        parentOrigin: "https://unlisted.example",
      },
      signedOrigin: null,
    },
  ])("gives the provider the origin the token was signed for: $name", async ({
    referer,
    destination,
    urlParams,
    signedOrigin,
  }) => {
    setReferer(referer, destination)

    const element = await WebchatPage({
      searchParams: Promise.resolve({ ...searchParams, ...urlParams }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ origin: signedOrigin }),
    )
    expect(
      (element as { props: { parentOrigin?: string | null } }).props
        .parentOrigin,
    ).toBe(signedOrigin)
  })

  test("still allows a referer-less iframe when authorizedDomains is empty", async () => {
    setReferer(null, "iframe")
    mockFindFirst.mockResolvedValue({ ...targetWebchat, authorizedDomains: [] })

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect(isValidElement(element)).toBe(true)
    expect(mockCreateWebchatAccessToken).toHaveBeenCalled()
  })

  test("keeps the chat on a frame reload when authorizedDomains is empty", async () => {
    setReferer("https://app.chatbotx.io/webchat", "iframe")
    mockFindFirst.mockResolvedValue({ ...targetWebchat, authorizedDomains: [] })

    await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        parentOrigin: "https://anywhere.example",
      }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://anywhere.example" }),
    )
  })

  test("renders the bot simulator's iframe on a white-label host", async () => {
    mockGetDomainFromHeader.mockResolvedValue("chat.reseller.example")
    setReferer("https://chat.reseller.example/bs/1/2", "iframe")

    await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        parentOrigin: "https://chat.reseller.example",
      }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://chat.reseller.example" }),
    )
  })

  test("does not trust a URL parent origin when a direct open has no referer", async () => {
    setReferer(null)

    await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        parentOrigin: "https://allowed.example",
      }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: null }),
    )
  })

  test("renders the chat for a first-party referer matching the app host", async () => {
    setReferer("https://app.chatbotx.io/some/path")

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect((element as { type: { name: string } }).type.name).toBe(
      "GuestSessionStoreProvider",
    )
  })

  test("mints an access token for the URL parent origin after a first-party referer", async () => {
    setReferer("https://app.chatbotx.io/webchat?workspaceId=1&webchatId=2")

    const element = await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        parentOrigin: "https://www.allowed.example",
      }),
    })

    expect(isValidElement(element)).toBe(true)
    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://www.allowed.example" }),
    )
  })

  test("keeps a token bound to an allowed third-party referer when the URL parent origin differs", async () => {
    setReferer("https://allowed.example/path")

    await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        parentOrigin: "https://attacker.test",
      }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://allowed.example/path" }),
    )
  })

  test("mints an access token from the domain parameter after a first-party referer", async () => {
    setReferer("https://app.chatbotx.io/webchat?workspaceId=1&webchatId=2")

    await WebchatPage({
      searchParams: Promise.resolve({
        ...searchParams,
        domain: "allowed.example",
      }),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "allowed.example" }),
    )
  })

  test("refuses an attacker referer even when the URL parent origin is allowed", async () => {
    setReferer("https://attacker.test")

    await expectRefused({ parentOrigin: "https://allowed.example" })
  })

  test("mints an access token from the referer when URL origin parameters are absent", async () => {
    setReferer("https://allowed.example/path")

    await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect(mockCreateWebchatAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://allowed.example/path" }),
    )
  })

  test("refuses a third-party referer not in authorizedDomains", async () => {
    setReferer("https://attacker.test")

    await expectRefused()
  })

  test("refuses a third-party referer when authorizedDomains is empty (fail closed)", async () => {
    mockFindFirst.mockResolvedValue({ ...targetWebchat, authorizedDomains: [] })
    setReferer("https://anyone.example")

    await expectRefused()
  })

  test("shows the chat-unavailable message when the workspace is scheduled for deletion", async () => {
    mockResolveFreezeReason.mockResolvedValue({
      freezeReason: "scheduledForDeletion",
    })
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    const rendered = JSON.stringify(element)
    expect(rendered).toContain("This chat is currently unavailable.")
  })

  test("shows the chat-unavailable message while the owner is blocked", async () => {
    mockResolveFreezeReason.mockResolvedValue({ freezeReason: "ownerBlocked" })
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    expect(JSON.stringify(element)).toContain(
      "This chat is currently unavailable.",
    )
    expect(mockResolveFreezeReason).toHaveBeenCalledExactlyOnceWith("1")
    expect(mockCreateWebchatAccessToken).not.toHaveBeenCalled()
  })

  test("checks scheduled deletion before the authorized-domain gate", async () => {
    mockResolveFreezeReason.mockResolvedValue({
      freezeReason: "scheduledForDeletion",
    })
    setReferer("https://attacker.test")

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    const rendered = JSON.stringify(element)
    expect(rendered).toContain("This chat is currently unavailable.")
    expect(rendered).not.toContain(
      "This website is not authorized to load this chat widget.",
    )
  })

  test("community render injects the branding menu entry for legacy rows", async () => {
    mockIsCommunity.mockReturnValue(true)
    mockFindFirst.mockResolvedValue({
      ...targetWebchat,
      authorizedDomains: [],
      persistentMenus: [
        { label: "Docs", type: "url", url: "https://docs.example" },
      ],
    })
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    const config = (
      element as {
        props: { config: { persistentMenus: { url?: string }[] } }
      }
    ).props.config
    expect(config.persistentMenus).toHaveLength(2)
    expect(config.persistentMenus.at(-1)).toEqual({
      label: "⚡ Built with chatbotx.io",
      type: "url",
      url: "https://app.chatbotx.io/?ref=selfhosted&channel=webchat",
    })
  })

  test("community render keeps an existing branding entry untouched", async () => {
    mockIsCommunity.mockReturnValue(true)
    const brandingUrl =
      "https://app.chatbotx.io/?ref=selfhosted&channel=webchat"
    mockFindFirst.mockResolvedValue({
      ...targetWebchat,
      authorizedDomains: [],
      persistentMenus: [{ label: "custom", type: "url", url: brandingUrl }],
    })
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    const config = (
      element as {
        props: { config: { persistentMenus: { url?: string }[] } }
      }
    ).props.config
    expect(config.persistentMenus).toEqual([
      { label: "custom", type: "url", url: brandingUrl },
    ])
  })

  test("non-community render leaves persistentMenus unchanged", async () => {
    mockIsCommunity.mockReturnValue(false)
    const menus = [{ label: "Docs", type: "url", url: "https://docs.example" }]
    mockFindFirst.mockResolvedValue({
      ...targetWebchat,
      authorizedDomains: [],
      persistentMenus: menus,
    })
    setReferer(null)

    const element = await WebchatPage({
      searchParams: Promise.resolve(searchParams),
    })

    const config = (
      element as {
        props: { config: { persistentMenus: { url?: string }[] } }
      }
    ).props.config
    expect(config.persistentMenus).toEqual(menus)
  })

  test("returns notFound when the webchat does not exist", async () => {
    mockFindFirst.mockResolvedValue(undefined)

    await expect(
      WebchatPage({ searchParams: Promise.resolve(searchParams) }),
    ).rejects.toThrow("notFound")
  })

  test("returns notFound when searchParams fail validation", async () => {
    await expect(
      WebchatPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("notFound")
  })
})

describe("WebchatUnavailablePage", () => {
  test("renders the refusal text", async () => {
    const rendered = JSON.stringify(await WebchatUnavailablePage())

    expect(rendered).toContain("Webchat unavailable")
    expect(rendered).toContain(
      "This website is not authorized to load this chat widget.",
    )
  })
})
