// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ ideas: vi.fn() }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateSuggestIdeasAPI: {
        key: () => ["ideas"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.ideas(input),
          queryKey: ["ideas", input],
        }),
      },
    },
  },
}))
vi.mock("../src/features/social-posts-ai/components/ai-failure-alert", () => ({
  AiFailureAlert: ({ onRetry }: { onRetry: () => void }) => (
    <button onClick={onRetry} type="button">
      Try again
    </button>
  ),
}))

const { IdeaCards } = await import(
  "../src/features/social-posts-ai/components/idea-cards"
)

const idea = (title: string) => ({
  id: title,
  source: "ai" as const,
  title,
})

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (node: React.ReactNode) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          {node}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).find((element) =>
    element.textContent?.includes(text),
  ) as HTMLElement | undefined
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  queryClient = makeQueryClient()
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("the idempotency key of an ideas request", () => {
  test("a retry key is not reused for the next request, so More ideas never replays it", async () => {
    h.ideas.mockRejectedValueOnce(new Error("down"))
    h.ideas.mockResolvedValue({ ideas: [idea("A"), idea("B")] })
    await render(
      <IdeaCards count={2} more onPick={vi.fn()} workspaceId="ws-1" />,
    )
    await press(button("Suggest"))
    expect(h.ideas.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()

    await press(button("Try again"))
    const retryKey = h.ideas.mock.calls[1]?.[0].idempotencyKey
    expect(retryKey).toEqual(expect.any(String))

    await press(button("See other ideas"))
    const more = h.ideas.mock.calls[2]?.[0]
    expect(more.excludeTitles).toEqual(["A", "B"])
    expect(more.idempotencyKey).toBeUndefined()
  })
})

describe("ideas are only asked for on a press", () => {
  test("a realtime resync (invalidate every query) neither asks again nor changes the cards", async () => {
    h.ideas.mockResolvedValueOnce({ ideas: [idea("A"), idea("B")] })
    h.ideas.mockResolvedValue({ ideas: [idea("C"), idea("D")] })
    await render(<IdeaCards count={2} onPick={vi.fn()} workspaceId="ws-1" />)
    await press(button("Suggest"))
    expect(h.ideas).toHaveBeenCalledTimes(1)

    await act(() => queryClient.invalidateQueries())
    await flush()

    expect(h.ideas).toHaveBeenCalledTimes(1)
    expect(button("A")).toBeDefined()
  })
})
