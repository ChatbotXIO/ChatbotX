import type { TenantSettings } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MessageItem } from "@/features/messages/components/message-item"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"
import { TenantProvider } from "@/features/tenant/tenant-settings-provider"

/** Echoes the key (and any values) back so assertions never depend on copy. */
vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", options).format(value),
  }),
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useLocale: () => "en",
}))

vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))

vi.mock("@/features/messages/components/whatsapp-call-card", () => ({
  WhatsappCallCard: () => null,
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

const tenantSettings = {
  storageUrl: "https://cdn.example.com",
} as unknown as TenantSettings

const renderItem = (message: MessageResourceWithRelations) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <TenantProvider settings={tenantSettings}>
        <MessageItem message={message} />
      </TenantProvider>,
    )
  })
  return container
}

afterEach(() => {
  if (root) {
    act(() => root?.unmount())
  }
  container?.remove()
  container = null
  root = null
})

const makeMessage = (overrides: Partial<MessageResourceWithRelations>) =>
  ({
    id: "msg-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    createdAt: new Date("2024-01-01T00:00:00Z"),
    messageType: "outgoing",
    type: "message",
    text: "",
    deletedAt: null,
    attributes: null,
    contentAttributes: null,
    attachments: [],
    ...overrides,
  }) as unknown as MessageResourceWithRelations

describe("MessageItem channel order", () => {
  test("renders the amount, the title and the note instead of an unsupported notice", () => {
    const el = renderItem(
      makeMessage({
        contentAttributes: {
          type: "channel_order",
          title: "sp1 description",
          amountText: "$124.00",
        },
      }),
    )

    expect(el.textContent).toContain('title:{"amountText":"$124.00"}')
    expect(el.textContent).toContain("sp1 description")
    expect(el.textContent).toContain("note")
    expect(el.textContent).not.toContain("unsupportedContent")
  })

  test("real sample 2 (no name) shows the amount and no title line", () => {
    const el = renderItem(
      makeMessage({
        contentAttributes: { type: "channel_order", amountText: "₫111" },
      }),
    )

    expect(el.textContent).toContain('title:{"amountText":"₫111"}')
    expect(el.textContent).toContain("note")
    expect(el.textContent).not.toContain("undefined")
    expect(el.querySelectorAll("span")).toHaveLength(2)
  })

  test("an unsent order shows no card", () => {
    const el = renderItem(
      makeMessage({
        deletedAt: new Date("2024-01-02T00:00:00Z"),
        contentAttributes: {
          type: "channel_order",
          title: "sp1 description",
          amountText: "$124.00",
        },
      }),
    )

    expect(el.textContent).not.toContain("sp1 description")
    expect(el.textContent).toContain("messageDeleted")
  })
})

describe("MessageItem unsupported content with a title", () => {
  test("shows the title and the open-the-app hint", () => {
    const el = renderItem(
      makeMessage({
        contentAttributes: {
          type: "unsupported_content",
          channelContentType: "fallback",
          title: "sp1 description",
        },
      }),
    )

    expect(el.textContent).toContain("sp1 description")
    expect(el.textContent).toContain("unsupportedContentOpenApp")
  })

  test("without a title it keeps the generic notice", () => {
    const el = renderItem(
      makeMessage({
        contentAttributes: {
          type: "unsupported_content",
          channelContentType: "other",
        },
      }),
    )

    expect(el.textContent).toContain("unsupportedContent")
    expect(el.textContent).not.toContain("unsupportedContentOpenApp")
  })
})
