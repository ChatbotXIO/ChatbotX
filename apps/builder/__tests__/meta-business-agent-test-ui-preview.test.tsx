// @vitest-environment jsdom

import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AgentTestChat } from "@/features/meta-business-agent/components/agent-test-chat"
import {
  type TestUiComponent,
  TestUiComponentPreview,
} from "@/features/meta-business-agent/components/test-ui-component-preview"
import { resetState, state } from "./meta-business-agent-panel.mocks"
import {
  baseReply,
  chatHarness,
  resetInfinite,
} from "./meta-business-agent-test-chat.helpers"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/tooltip", async () =>
  (await import("./meta-business-agent-panel.mocks")).tooltipMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (
    await import("./meta-business-agent-test-chat.helpers")
  ).reactQueryWithInfinite(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-test-chat.helpers")).orpcWithInfinite(),
)

const card = { text: "Card text", imageHost: "img.example", buttons: ["Pick"] }

type PreviewCase = {
  name: string
  component: TestUiComponent
  visible: string[]
  technical: string[]
}

const CASES: PreviewCase[] = [
  {
    name: "replyButtons",
    component: {
      type: "replyButtons",
      id: "id-1",
      bodyText: "Pick one",
      buttons: ["Yes", "No"],
    },
    visible: ["Pick one", "Yes", "No"],
    technical: ["id-1"],
  },
  {
    name: "list",
    component: {
      type: "list",
      id: null,
      bodyText: "Choose",
      buttonText: "Open list",
      rows: [{ title: "Row A", description: "About A" }],
    },
    visible: ["Choose", "Open list", "Row A", "About A"],
    technical: [],
  },
  {
    name: "ctaUrl",
    component: {
      type: "ctaUrl",
      id: null,
      bodyText: "See it",
      buttonLabel: "Visit",
      host: "shop.example",
    },
    visible: ["See it", "Visit"],
    technical: ["shop.example"],
  },
  {
    name: "catalogMessage",
    component: { type: "catalogMessage", id: null, bodyText: "Our catalog" },
    visible: ["Our catalog", "components.catalog"],
    technical: [],
  },
  {
    name: "multiProduct",
    component: {
      type: "multiProduct",
      id: null,
      headerText: "Shoes",
      bodyText: "Our picks",
      productRetailerIds: ["sku-1", "sku-2"],
    },
    visible: ["Shoes", "Our picks", 'components.productCount:{"count":2}'],
    technical: ["sku-1, sku-2"],
  },
  {
    name: "image",
    component: {
      type: "image",
      id: null,
      caption: "A photo",
      host: "cdn.example",
    },
    visible: ["components.image", "A photo"],
    technical: ["cdn.example"],
  },
  {
    name: "video",
    component: {
      type: "video",
      id: null,
      caption: "A clip",
      host: "cdn.example",
    },
    visible: ["components.video", "A clip"],
    technical: ["cdn.example"],
  },
  {
    name: "document",
    component: {
      type: "document",
      id: null,
      fileName: "menu.pdf",
      caption: null,
      host: "files.example",
    },
    visible: ["menu.pdf"],
    technical: ["files.example"],
  },
  {
    name: "location",
    component: {
      type: "location",
      id: null,
      name: "Our shop",
      address: "1 Main St",
      latitude: 1.5,
      longitude: 2.5,
    },
    visible: ["Our shop", "1 Main St", "1.5, 2.5"],
    technical: [],
  },
  {
    name: "locationRequest",
    component: {
      type: "locationRequest",
      id: null,
      bodyText: "Share your location",
    },
    visible: ["Share your location"],
    technical: [],
  },
  {
    name: "carouselQuickReply",
    component: {
      type: "carouselQuickReply",
      id: null,
      bodyText: "Swipe",
      cards: [card],
    },
    visible: ["Swipe", "Card text", "Pick"],
    technical: ["img.example"],
  },
  {
    name: "carouselMultiQuickReply",
    component: {
      type: "carouselMultiQuickReply",
      id: null,
      bodyText: "Swipe",
      cards: [card],
    },
    visible: ["Swipe", "Card text", "Pick"],
    technical: ["img.example"],
  },
  {
    name: "carouselUrl",
    component: {
      type: "carouselUrl",
      id: null,
      bodyText: "Swipe",
      cards: [
        {
          text: "Card text",
          imageHost: "img.example",
          buttonLabel: "Open",
          host: "go.example",
        },
      ],
    },
    visible: ["Swipe", "Card text", "Open"],
    technical: ["img.example", "go.example"],
  },
  {
    name: "flow",
    component: { type: "flow", id: null, flowId: 4242 },
    visible: ["components.flow"],
    technical: ["4242"],
  },
  {
    name: "unsupported",
    component: { type: "unsupported", id: null, originalType: "mystery" },
    visible: ["components.unsupported"],
    technical: ["mystery"],
  },
]

describe("test UI component preview", () => {
  const h = chatHarness()

  beforeEach(() => {
    resetState()
    resetInfinite()
    document.body.append(h.container)
  })
  afterEach(() => {
    act(() => h.root.render(null))
    h.container.remove()
  })

  const renderPreview = (component: TestUiComponent) =>
    act(() => h.root.render(<TestUiComponentPreview component={component} />))

  describe.each(CASES)("$name", ({ component, visible, technical }) => {
    test("shows its text, is labelled not clickable and has nothing to click", async () => {
      await renderPreview(component)

      for (const text of visible) {
        expect(h.text()).toContain(text)
      }
      expect(h.text()).toContain("components.previewLabel")
      expect(h.container.querySelector("a, input")).toBeNull()
      expect(
        Array.from(h.container.querySelectorAll("button")).map(
          (button) => button.textContent,
        ),
      ).not.toContain("Yes")
    })

    test("keeps hosts and ids under technical details", async () => {
      await renderPreview(component)
      for (const text of technical) {
        expect(h.text()).not.toContain(text)
      }
      if (technical.length === 0) {
        return
      }

      await h.click(h.buttonByText("components.technicalDetails"))

      for (const text of technical) {
        expect(h.text()).toContain(text)
      }
    })
  })

  test("simulated reply buttons are disabled elements with no handlers", async () => {
    await renderPreview(CASES[0].component)

    const yes = Array.from(h.container.querySelectorAll("span")).find(
      (element) => element.textContent === "Yes",
    )

    expect(yes?.getAttribute("aria-disabled")).toBe("true")
  })

  describe("in the chat", () => {
    const renderChat = () =>
      act(() =>
        h.root.render(
          <AgentTestChat
            canManage
            inboxId="inbox-1"
            onAddBusinessInfo={vi.fn()}
            onAddFaq={vi.fn()}
            onReplyReceived={vi.fn()}
            workspaceId="ws-1"
          />,
        ),
      )
    const receive = (overrides: object) =>
      act(async () =>
        state.mutations["mba.sendTestMessage"].options.onSuccess({
          ...baseReply,
          ...overrides,
        }),
      )

    test("shows each component of a reply and a generic name per offered product", async () => {
      await renderChat()

      await receive({
        uiComponents: [CASES[0].component, CASES[8].component],
        productVariantIds: ["v-1", "v-2"],
      })

      expect(h.text()).toContain("Pick one")
      expect(h.text()).toContain("Our shop")
      expect(h.text().split("components.product").length - 1).toBe(2)
      expect(h.text()).not.toContain("v-1")
    })

    test("shows the plain reason for a known no-reply code and offers a new chat", async () => {
      await renderChat()
      await receive({ reply: "", noReplyReason: "ELIGIBILITY_CHECK_FAILED" })
      expect(h.text()).toContain("noReplyReasons.title")
      expect(h.text()).toContain("noReplyReasons.handedOver")
      expect(h.text()).not.toContain("ELIGIBILITY_CHECK_FAILED")

      await h.click(h.buttonByText("noReplyReasons.startNewChat"))
      await h.click(h.buttonByText("newChatConfirm.confirm"))

      expect(h.text()).not.toContain("noReplyReasons.handedOver")
    })

    test("falls back to a generic sentence for an unknown no-reply code", async () => {
      await renderChat()

      await receive({ reply: "", noReplyReason: "SOMETHING_NEW" })

      expect(h.text()).toContain("noReplyReasons.generic")
      expect(h.text()).not.toContain("SOMETHING_NEW")
      expect(h.buttonByText("noReplyReasons.startNewChat")).toBeUndefined()
    })
  })
})
