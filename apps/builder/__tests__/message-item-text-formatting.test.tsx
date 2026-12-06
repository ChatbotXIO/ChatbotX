import { previewTextFormatting } from "@chatbotx.io/flow-config"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MessageItem } from "@/features/messages/components/message-item"
import type { MessageResourceWithRelations } from "@/features/messages/schema/resource"

/** Echoes the key back so assertions never depend on the English copy. */
vi.mock("next-intl", () => ({
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", options).format(value),
  }),
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}))

// MessageItem -> MessageActions -> MediaLibraryTrigger, which imports its
// `"use server"` query modules at module scope. Next.js rewrites those to RPC
// stubs, but vitest evaluates them for real, dragging in the
// `@chatbotx.io/business` barrel and a live pg Pool — which throws on
// `env.DATABASE_URL` under the browser-conditions preset. Stubbing the
// trigger cuts that chain and keeps this test about text formatting.
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: () => null,
}))

// Same chain as media-library-trigger above: the real card pulls in
// `useOutboundCallMode`/`useWhatsappCallStarter`, which reach the same
// `"use server"` calling actions. Call card contents are covered by
// whatsapp-call-card.test.tsx; this test is only about text formatting.
vi.mock("@/features/messages/components/whatsapp-call-card", () => ({
  WhatsappCallCard: () => <div data-slot="whatsapp-call-card">audioCall</div>,
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderComponent(ui: React.ReactElement) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(ui)
  })
  return container
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  container?.remove()
  container = null
  root = null
})

const makeMessage = (text: string) =>
  ({
    id: "msg-1",
    workspaceId: "ws-1",
    conversationId: "conv-1",
    createdAt: new Date("2024-01-01T00:00:00Z"),
    messageType: "outgoing",
    type: "message",
    text,
    deletedAt: null,
    attributes: null,
    contentAttributes: null,
    attachments: [],
  }) as unknown as MessageResourceWithRelations

const TEXT = "*bold* _italic_ ~strike~ `code`\n> quoted\n- item"

const bubble = (channel: string | undefined, text = TEXT) =>
  renderComponent(
    <MessageItem
      message={makeMessage(text)}
      textFormatting={previewTextFormatting(channel)}
    />,
  )

describe("MessageItem text formatting", () => {
  test("a channel that renders every style shows them all", () => {
    for (const channel of ["whatsapp", "webchat"]) {
      const el = bubble(channel)
      expect(el.querySelector("strong")?.textContent).toBe("bold")
      expect(el.querySelector("em")?.textContent).toBe("italic")
      expect(el.querySelector("s")?.textContent).toBe("strike")
      expect(el.querySelector("code")?.textContent).toBe("code")
      expect(el.textContent).toContain("- item")
      expect(el.textContent).not.toContain("> quoted")
    }
  })

  test("Messenger shows what its app shows: code and quote markers removed", () => {
    const el = bubble("messenger")
    expect(el.querySelector("s")?.textContent).toBe("strike")
    expect(el.querySelector("code")).toBeNull()
    expect(el.querySelector("pre")?.textContent).toBe(
      "bold italic strike code\nquoted\n- item",
    )
  })

  test("a channel that formats nothing keeps the raw text", () => {
    expect(bubble("zalo").querySelector("pre")?.textContent).toBe(TEXT)
  })

  test("a bubble given no formatting keeps the raw text", () => {
    const el = renderComponent(<MessageItem message={makeMessage(TEXT)} />)
    expect(el.querySelector("strong")).toBeNull()
    expect(el.querySelector("pre")?.textContent).toBe(TEXT)
  })
})
