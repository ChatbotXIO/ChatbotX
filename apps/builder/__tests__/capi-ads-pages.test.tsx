// @vitest-environment node

import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findMessenger: vi.fn(),
  findInstagram: vi.fn(),
  findWhatsapp: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND")
  }),
}))

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/features/integration-messenger/queries", () => ({
  findIntegrationMessenger: mocks.findMessenger,
}))
vi.mock("@/features/integration-instagram/queries", () => ({
  findIntegrationInstagram: mocks.findInstagram,
}))
// Only the WhatsApp lookup exists on the mock: these pages must not touch
// `metaConversionsService` (a live scope refresh) or any credential.
vi.mock("@chatbotx.io/business", () => ({
  integrationWhatsappService: { findByIdForWorkspace: mocks.findWhatsapp },
}))
vi.mock("@/features/meta-conversions/components/capi-settings-summary", () => ({
  CapiSettingsSummary: () => null,
}))

const { default: MessengerAdsPage } = await import(
  "../src/app/space/[workspaceId]/messengers/[id]/ads/page"
)
const { default: InstagramAdsPage } = await import(
  "../src/app/space/[workspaceId]/instagrams/[id]/ads/page"
)
const { default: WhatsappAdsPage } = await import(
  "../src/app/space/[workspaceId]/(integrations)/whatsapps/[id]/(admin)/ads/page"
)

const params = (id = "7") => ({
  params: Promise.resolve({ workspaceId: "100", id }),
})
const CIPHERTEXT = { iv: "SECRET-IV", content: "SECRET-CONTENT" }
const propsOf = (element: unknown) =>
  (element as { props: Record<string, unknown> }).props

beforeEach(() => {
  vi.clearAllMocks()
})

describe("Messenger Ads page", () => {
  const row = {
    id: "7",
    inboxId: "70",
    datasetId: "ds-1",
    capiTestEventCode: "T1",
    hasCapiScope: false,
    capiDisconnectedAt: null,
    capiAccessToken: CIPHERTEXT,
    auth: { tokens: { accessToken: "page-token" } },
  }

  test("derives the connection on the server and hands the summary only plain fields", async () => {
    mocks.findMessenger.mockResolvedValue(row)

    const props = propsOf(await MessengerAdsPage(params()))

    expect(props).toEqual({
      channel: "messenger",
      connection: "connected",
      integration: { id: "7", inboxId: "70" },
      workspaceId: "100",
    })
    expect(JSON.stringify(props)).not.toContain("SECRET")
    expect(JSON.stringify(props)).not.toContain("page-token")
  })

  test("a disconnected integration reads as not connected whatever it stores", async () => {
    mocks.findMessenger.mockResolvedValue({
      ...row,
      capiDisconnectedAt: new Date("2026-10-01T00:00:00.000Z"),
    })

    expect(propsOf(await MessengerAdsPage(params())).connection).toBe(
      "notConnected",
    )
  })

  test("rejects a malformed route", async () => {
    await expect(
      MessengerAdsPage({
        params: Promise.resolve({ workspaceId: "100", id: "not-a-number" }),
      }),
    ).rejects.toThrow("NOT_FOUND")
  })
})

describe("Instagram Ads page", () => {
  const row = {
    id: "9",
    inboxId: "90",
    type: "facebook",
    datasetId: "ds-2",
    capiTestEventCode: null,
    hasCapiScope: true,
    capiDisconnectedAt: null,
    capiAccessToken: null,
  }

  test("keeps a legacy row with its dataset and stored scope connected", async () => {
    mocks.findInstagram.mockResolvedValue(row)

    expect(propsOf(await InstagramAdsPage(params("9")))).toMatchObject({
      channel: "instagram",
      connection: "connected",
      integration: { id: "9", inboxId: "90" },
      unsupported: false,
      children: null,
    })
  })

  test("marks Business Login unsupported and explains how to connect through Facebook", async () => {
    mocks.findInstagram.mockResolvedValue({ ...row, type: "instagram" })

    const props = propsOf(await InstagramAdsPage(params("9")))

    expect(props.unsupported).toBe(true)
    const markup = renderToStaticMarkup(props.children as ReactNode)
    expect(markup).toContain("unsupportedExplanation")
    expect(markup).toContain(
      "/channels/create?channel=instagram-facebook&amp;workspaceId=100",
    )
  })
})

describe("WhatsApp Ads page", () => {
  const row = {
    id: "3",
    inboxId: "30",
    datasetId: "ds-3",
    capiTestEventCode: null,
    hasCapiScope: false,
    capiDisconnectedAt: null,
    capiAccessToken: null,
    isCoexist: true,
  }

  test("keeps a dataset-only row connected and needs no platform credential", async () => {
    mocks.findWhatsapp.mockResolvedValue(row)

    expect(propsOf(await WhatsappAdsPage(params("3")))).toEqual({
      channel: "whatsapp",
      connection: "connected",
      integration: { id: "3", inboxId: "30" },
      workspaceId: "100",
    })
  })

  test("a missing integration is a 404", async () => {
    mocks.findWhatsapp.mockResolvedValue(null)

    await expect(WhatsappAdsPage(params("3"))).rejects.toThrow("NOT_FOUND")
  })
})
