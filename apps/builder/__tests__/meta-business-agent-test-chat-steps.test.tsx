// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AgentTestChat } from "@/features/meta-business-agent/components/agent-test-chat"
import { resetState, state } from "./meta-business-agent-panel.mocks"
import {
  baseReply,
  chatHarness,
  infinite,
  resetInfinite,
} from "./meta-business-agent-test-chat.helpers"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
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

const STEPS = "mba.listTestSteps"
const TITLE = "metaBusinessAgent.testChat.steps.title"

const step = (overrides: object = {}) => ({
  kind: "model",
  status: null,
  latencyMs: 900,
  modelOutputPreview: null,
  toolName: null,
  toolInput: null,
  toolOutput: null,
  truncated: false,
  ...overrides,
})
const turn = (overrides: object = {}) => ({
  turnId: "traj_1",
  timestamp: new Date(Date.now() - 1000),
  latencyMs: 2800,
  steps: [
    step(),
    step({
      kind: "tool",
      status: "success",
      toolName: "search_products",
      toolInput: '{"q":"runner"}',
      toolOutput: "3 results",
      latencyMs: 1200,
    }),
  ],
  ...overrides,
})
const pages = (turns: object[], nextCursor: string | null = null) => ({
  pages: [{ turns, nextCursor }],
})

describe("test chat steps", () => {
  const h = chatHarness()
  const onReplyReceived = vi.fn()

  const render = (canManage = true) =>
    act(() =>
      h.root.render(
        <AgentTestChat
          canManage={canManage}
          inboxId="inbox-1"
          onAddBusinessInfo={vi.fn()}
          onAddFaq={vi.fn()}
          onReplyReceived={onReplyReceived}
          workspaceId="ws-1"
        />,
      ),
    )
  const receive = (overrides: object = {}) =>
    act(async () =>
      state.mutations["mba.sendTestMessage"].options.onSuccess({
        ...baseReply,
        ...overrides,
      }),
    )
  const openSteps = () => h.click(h.buttonByText(TITLE))

  beforeEach(() => {
    resetState()
    resetInfinite()
    onReplyReceived.mockClear()
    state.refetch.mockClear()
    document.body.append(h.container)
  })
  afterEach(() => {
    act(() => h.root.render(null))
    h.container.remove()
  })

  test("calls onReplyReceived after each successful reply and tags the card for scrolling", async () => {
    await render()
    await receive()
    await receive({ messageId: "m-2" })

    expect(onReplyReceived).toHaveBeenCalledTimes(2)
    expect(h.container.querySelector("#mba-test-chat")).not.toBeNull()
  })

  test("members never see the steps or trigger the request", async () => {
    await render(false)
    await receive()

    expect(h.text()).not.toContain(TITLE)
    expect(infinite.calls).not.toHaveBeenCalled()
  })

  test("does not fetch until the section is opened, then asks for this chat", async () => {
    await render()
    await receive()
    expect(infinite.calls).not.toHaveBeenCalled()

    await openSteps()

    expect(infinite.inputs[0]).toEqual({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      conversationId: "conv-1",
    })
  })

  test("shows a skeleton only while the steps load", async () => {
    state.queries[STEPS] = { isPending: true }
    await render()
    await receive()
    await openSteps()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.text()).not.toContain("steps.unavailable")
  })

  test("shows the model and tool steps of the matching turn with their timings", async () => {
    state.queries[STEPS] = { data: pages([turn()]) }
    await render()
    await receive()
    await openSteps()

    expect(h.text()).toContain("steps.model")
    expect(h.text()).toContain(
      'steps.toolWithStatus:{"toolName":"search_products","status":"metaBusinessAgent.testChat.steps.statusSuccess"}',
    )
    expect(h.text()).toContain('steps.seconds:{"seconds":"1.2"}')
  })

  test("shows Meta's internal tool name as connector > tool, and keeps the raw name under technical details", async () => {
    const raw = "integration_1376087872261729_echo_api__echo_get"
    state.queries[STEPS] = {
      data: pages([
        turn({
          steps: [step({ kind: "tool", status: "success", toolName: raw })],
        }),
      ]),
    }
    await render()
    await receive()
    await openSteps()

    expect(h.text()).toContain('"toolName":"echo_api › echo_get"')
    expect(h.text()).not.toContain(raw)

    await h.click(h.buttonByText("steps.technicalDetails"))
    expect(h.text()).toContain(raw)
  })

  test("keeps raw tool data under technical details", async () => {
    state.queries[STEPS] = { data: pages([turn()]) }
    await render()
    await receive()
    await openSteps()
    expect(h.text()).not.toContain('{"q":"runner"}')
    expect(h.text()).not.toContain("traj_1")

    await h.click(h.buttonByText("steps.technicalDetails"))

    expect(h.text()).toContain('{"q":"runner"}')
    expect(h.text()).toContain("3 results")
    expect(h.text()).toContain('steps.turnId:{"turnId":"traj_1"}')
    expect(h.text()).toContain('steps.totalSeconds:{"seconds":"2.8"}')
  })

  test("notes when a step was cut", async () => {
    state.queries[STEPS] = {
      data: pages([turn({ steps: [step({ truncated: true })] })]),
    }
    await render()
    await receive()
    await openSteps()
    await h.click(h.buttonByText("steps.technicalDetails"))

    expect(h.text()).toContain("steps.truncated")
  })

  test("says details are unavailable when no turn qualifies and lists every turn on request", async () => {
    state.queries[STEPS] = {
      data: pages([
        turn({ turnId: "old", timestamp: new Date(Date.now() - 600_000) }),
      ]),
    }
    await render()
    await receive()
    await openSteps()
    expect(h.text()).toContain("steps.unavailable")

    await h.click(h.buttonByText("steps.seeAll"))

    expect(h.text()).not.toContain("steps.unavailable")
    expect(h.text()).toContain("steps.model")
  })

  test("pages through the full timeline with Load more until the cursor ends", async () => {
    // `hasNextPage` belongs to the infinite-query stand-in, not the shared record.
    const withNextPage = { data: pages([], "next"), hasNextPage: true }
    state.queries[STEPS] = withNextPage
    await render()
    await receive()
    await openSteps()
    await h.click(h.buttonByText("steps.seeAll"))

    await h.click(h.buttonByText("steps.loadMore"))

    expect(infinite.fetchNextPage).toHaveBeenCalledTimes(1)
  })

  test("offers a single manual Check again when the steps list is empty", async () => {
    state.queries[STEPS] = { data: pages([turn({ steps: [] })]) }
    await render()
    await receive()
    await openSteps()

    await h.click(h.buttonByText("steps.checkAgain"))

    expect(state.refetch).toHaveBeenCalledTimes(1)
    expect(h.buttonByText("steps.checkAgain")).toBeUndefined()
  })

  test("only the newest reply offers Check again", async () => {
    state.queries[STEPS] = { data: pages([]) }
    await render()
    await receive()
    await receive({ messageId: "m-2" })
    const toggles = Array.from(h.container.querySelectorAll("button")).filter(
      (button) => button.textContent?.includes(TITLE),
    )

    await h.click(toggles[0])

    expect(h.buttonByText("steps.checkAgain")).toBeUndefined()
  })

  test("shows a retry with the plain error when the steps fail to load", async () => {
    state.queries[STEPS] = {
      isError: true,
      error: new ORPCError("tooManyRequests"),
    }
    await render()
    await receive()
    await openSteps()

    expect(h.container.querySelector('p[role="alert"]')?.textContent).toBe(
      "metaBusinessAgent.errors.rateLimited",
    )
    await h.click(h.buttonByText("actions.retry"))
    expect(state.refetch).toHaveBeenCalledTimes(1)
  })
})
