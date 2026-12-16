// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  ask: vi.fn(),
  onOpenChange: vi.fn(),
  update: vi.fn(),
}))

const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: { privateAssistantAPI: mutation((i) => h.ask(i)) },
    socialPostsAPIs: {
      privateCountSocialPostsAPI: { key: () => ["count"] },
      privateListSocialPostsAPI: { key: () => ["list"] },
      privateUpdateSocialPostAPI: mutation((i) => h.update(i)),
    },
  },
}))
vi.mock("@chatbotx.io/ui/components/ui/sheet", () => ({
  Sheet: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div>{children}</div> : null,
  SheetContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SheetDescription: ({ children }: { children: React.ReactNode }) => (
    <p>{children}</p>
  ),
  SheetHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  SheetTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
}))

const { AssistantPanel } = await import(
  "../src/features/social-posts-ai/components/assistant-panel"
)

const W = "ws-1"
const PROPOSAL = {
  kind: "schedule",
  scheduledAt: "2026-12-14T12:00:00.000Z",
  socialPostId: "p1",
  updatedAt: "2026-12-14T09:00:00.000Z",
}

let container: HTMLDivElement
let root: Root

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}
const render = async () => {
  act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <AssistantPanel onOpenChange={h.onOpenChange} open workspaceId={W} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const button = (name: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) =>
      element.textContent?.trim() === name ||
      element.getAttribute("aria-label") === name,
  )
const ask = async (text: string) => {
  const box = container.querySelector("textarea") as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set
  act(() => {
    setter?.call(box, text)
    box.dispatchEvent(new Event("input", { bubbles: true }))
  })
  act(() => button("Send")?.click())
  await flush()
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.ask.mockResolvedValue({
    draftIds: ["d9"],
    proposals: [PROPOSAL],
    reply: "I suggest noon.",
  })
  h.update.mockResolvedValue({ id: "p1" })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("AssistantPanel", () => {
  test("no call when the panel opens", async () => {
    await render()

    expect(h.ask).not.toHaveBeenCalled()
  })

  test("sends the conversation and shows the reply, the draft link and the proposal", async () => {
    await render()

    await ask("When should I post?")

    expect(h.ask.mock.calls[0]?.[0]).toMatchObject({
      messages: [{ role: "user", text: "When should I post?" }],
      workspaceId: W,
    })
    expect(h.ask.mock.calls[0]?.[0].idempotencyKey).toEqual(expect.any(String))
    expect(container.textContent).toContain("I suggest noon.")
    expect(
      container.querySelector("a[href='/space/ws-1/posts/d9/edit']"),
    ).not.toBeNull()
    expect(h.update).not.toHaveBeenCalled()
  })

  test("Apply sends onlyIfUnchangedSince", async () => {
    await render()
    await ask("Schedule it")

    act(() => button("Apply")?.click())
    await flush()

    expect(h.update).toHaveBeenCalledWith({
      id: "p1",
      onlyIfUnchangedSince: PROPOSAL.updatedAt,
      scheduledAt: PROPOSAL.scheduledAt,
      workspaceId: W,
    })
    expect(button("Applied")).toBeDefined()
  })

  test("a 409 socialPostChangedMeanwhile says the post changed and asks again", async () => {
    h.update.mockRejectedValue(
      new ORPCError("socialPostChangedMeanwhile", { status: 409 }),
    )
    await render()
    await ask("Schedule it")

    act(() => button("Apply")?.click())
    await flush()

    expect(container.textContent).toContain(
      "The post changed since this suggestion. Ask again.",
    )
  })

  test("a question whose answer was lost goes back to the box once, and sending it again keeps its key", async () => {
    h.ask.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    await render()
    await ask("Write a post")

    const box = container.querySelector("textarea") as HTMLTextAreaElement
    expect(box.value).toBe("Write a post")
    expect(container.querySelectorAll("ol > li")).toHaveLength(0)

    act(() => button("Send")?.click())
    await flush()

    const [first, second] = h.ask.mock.calls.map((call) => call[0])
    expect(second.messages).toEqual([{ role: "user", text: "Write a post" }])
    expect(second.idempotencyKey).toBe(first.idempotencyKey)
  })

  test.each([
    ["aiNotConnected", "Connect AI", "/space/ws-1/posts/ai-in-use"],
    [
      "aiNeedsReconfiguration",
      "Open Integrations",
      "/space/ws-1/settings/integrations",
    ],
  ])("an answer refused with %s offers %s", async (code, label, href) => {
    h.ask.mockRejectedValueOnce(new ORPCError(code, { status: 409 }))
    await render()
    await ask("Write a post")

    const link = Array.from(container.querySelectorAll("a")).find(
      (a) => a.textContent === label,
    )
    expect(link?.getAttribute("href")).toBe(href)

    act(() => link?.click())
    expect(h.onOpenChange).toHaveBeenCalledWith(false)
  })

  test.each([
    "Open the draft",
    "Open the post",
  ])("%s closes the panel, which would cover the page it opens", async (label) => {
    await render()
    await ask("Write a post")

    const link = Array.from(container.querySelectorAll("a")).find((a) =>
      a.textContent?.includes(label),
    )
    act(() => link?.click())
    expect(h.onOpenChange).toHaveBeenCalledWith(false)
  })

  test("a follow-up sends the earlier turns too", async () => {
    await render()
    await ask("First")
    await ask("Second")

    expect(h.ask.mock.calls[1]?.[0].messages).toEqual([
      { role: "user", text: "First" },
      { role: "assistant", text: "I suggest noon." },
      { role: "user", text: "Second" },
    ])
  })

  test("a long conversation is cut to what the API takes, the new question always included", async () => {
    h.ask.mockResolvedValue({
      draftIds: [],
      proposals: [],
      reply: "r".repeat(11_000),
    })
    await render()
    await ask("first")
    await ask("second")
    await ask("third")

    const sent = h.ask.mock.calls.at(-1)?.[0].messages as { text: string }[]
    const chars = sent.reduce((sum, message) => sum + message.text.length, 0)
    expect(chars).toBeLessThanOrEqual(20_000)
    expect(sent.at(-1)?.text).toBe("third")
  })
})
