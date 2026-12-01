// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { describe, expect, test, vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"
import { panelHarness, setValue } from "./meta-business-agent-panel.test-utils"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("next/link", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextLinkMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/tooltip", async () =>
  (await import("./meta-business-agent-panel.mocks")).tooltipMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

describe("Meta AI agent test chat", () => {
  const h = panelHarness()
  const {
    container,
    render,
    setOverview,
    buttonByText,
    click,
    submit,
    inOrder,
    textNode,
  } = h

  describe("test chat", () => {
    const type = async (text: string) => {
      const input = container.querySelector("input") as HTMLInputElement
      await act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, text)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(() => {
        container
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          )
      })
    }
    const reply = (overrides: object = {}) => ({
      reply: "Hello",
      conversationId: "conv-1",
      quickReplies: [],
      handoverReason: null,
      noReplyReason: null,
      ...overrides,
    })

    test("keeps the conversationId across turns and New chat clears it", async () => {
      setOverview("off")
      render()
      await type("hi")
      const send = state.mutations["mba.sendTestMessage"]
      expect(send.mutate).toHaveBeenLastCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        message: "hi",
      })
      await act(async () => send.options.onSuccess(reply()))
      expect(container.textContent).toContain("Hello")
      await type("again")
      expect(
        state.mutations["mba.sendTestMessage"].mutate,
      ).toHaveBeenLastCalledWith({
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        message: "again",
        conversationId: "conv-1",
      })
      click(buttonByText("testChat.newChat"))
      await type("fresh")
      const last = state.mutations["mba.sendTestMessage"].mutate.mock.lastCall
      expect(last?.[0]).not.toHaveProperty("conversationId")
    })

    test("shows the handover hint, quick replies and errors", async () => {
      setOverview("off")
      render()
      await type("hi")
      const send = state.mutations["mba.sendTestMessage"]
      await act(async () =>
        send.options.onSuccess(
          reply({
            handoverReason: "missingInformation",
            quickReplies: ["Yes please"],
          }),
        ),
      )
      expect(container.textContent).toContain("testChat.handoverMissing")
      expect(buttonByText("Yes please")).toBeDefined()
      await act(async () =>
        send.options.onError(new ORPCError("tooManyRequests")),
      )
      expect(container.querySelector('p[role="alert"]')?.textContent).toBe(
        "metaBusinessAgent.errors.rateLimited",
      )
      await act(async () =>
        send.options.onError(new ORPCError("metaBusinessAgentBusy")),
      )
      expect(container.querySelector('p[role="alert"]')?.textContent).toBe(
        "metaBusinessAgent.errors.busy",
      )
      await act(async () =>
        send.options.onError(new ORPCError("metaBusinessAgentContentRejected")),
      )
      expect(container.querySelector('p[role="alert"]')?.textContent).toBe(
        "metaBusinessAgent.errors.contentRejected",
      )
    })

    test("disables the input while a reply is pending", () => {
      setOverview("off")
      state.pending["mba.sendTestMessage"] = true
      render()
      expect(
        (container.querySelector("input") as HTMLInputElement).disabled,
      ).toBe(true)
    })
  })

  describe("mockup conformance", () => {
    test("the input is labelled, the placeholder invites a question, Send is text only", () => {
      setOverview("off")
      render()
      const input = container.querySelector("input") as HTMLInputElement
      expect(input.getAttribute("aria-label")).toBe(
        "metaBusinessAgent.testChat.inputLabel",
      )
      expect(input.placeholder).toBe("metaBusinessAgent.testChat.placeholder")
      expect(buttonByText("actions.send").querySelector("svg")).toBeNull()
    })

    test("Send shows only a spinner while pending", () => {
      setOverview("off")
      state.pending["mba.sendTestMessage"] = true
      render()
      expect(buttonByText("actions.send").querySelector("svg")).not.toBeNull()
    })

    test("the handover action is an inline link inside the sentence", async () => {
      setOverview("off")
      render()
      const input = container.querySelector("input") as HTMLInputElement
      await act(() => setValue(input, "hi"))
      await act(() => {
        container
          .querySelector("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          )
      })
      await act(async () =>
        state.mutations["mba.sendTestMessage"].options.onSuccess({
          reply: "Hello",
          conversationId: "c",
          quickReplies: [],
          handoverReason: "missingInformation",
          noReplyReason: null,
        }),
      )
      const action = buttonByText("testChat.addBusinessInfo")
      const sentence = action.closest("p")
      expect(sentence?.textContent).toContain("testChat.handoverMissing")
      expect(action.className).toContain("h-auto p-0")
      expect(action.className).toContain("underline-offset-4")
    })

    test("test chat shows the handover hint, then a chip, then the input", async () => {
      setOverview("off")
      render()
      const input = container.querySelector("input") as HTMLInputElement
      await act(() => setValue(input, "hi"))
      await submit(input)
      await act(async () =>
        state.mutations["mba.sendTestMessage"].options.onSuccess({
          reply: "Hello",
          conversationId: "c",
          quickReplies: ["Yes please"],
          handoverReason: "missingInformation",
          noReplyReason: null,
        }),
      )
      expect(
        inOrder([
          textNode("testChat.handoverMissing") ??
            container.querySelector('[role="alert"], [data-slot="alert"]'),
          buttonByText("Yes please"),
          container.querySelector("input"),
        ]),
      ).toBe(true)
    })
  })
})
