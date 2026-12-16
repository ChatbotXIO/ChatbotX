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
  draft: vi.fn(),
  ideas: vi.fn(),
  status: vi.fn(),
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateDraftFromIdeaAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.draft(input),
        }),
      },
      privateGetStatusAPI: query("ai-status", () => h.status()),
      privateSuggestIdeasAPI: query("ideas", (input) => h.ideas(input)),
    },
  },
}))

const { ComposerEmptyIdeas } = await import(
  "../src/features/social-posts-ai/components/composer-empty-ideas"
)

const W = "ws-1"
const TECHNICAL_TERMS = /model|provider|integration/i
const idea = (id: string, title: string) => ({
  brief: "",
  channelPostId: null,
  claims: [],
  id,
  needsInput: null,
  productId: null,
  source: "pageFit",
  title,
})

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>
const onFill = vi.fn()

type Props = Partial<Parameters<typeof ComposerEmptyIdeas>[0]>
const render = async (props: Props = {}) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <ComposerEmptyIdeas
            destinationIds={["fb", "ig"]}
            disabled={false}
            language={null}
            onFill={onFill}
            text=""
            workspaceId={W}
            {...props}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
  await flush()
}
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttons = () => Array.from(document.body.querySelectorAll("button"))
const buttonByText = (text: string) =>
  buttons().find((element) => element.textContent?.includes(text))
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

// Ideas are a paid AI call: nothing is asked until the seller presses the button.
const renderIdeas = async (props: Props = {}) => {
  await render(props)
  await press(buttonByText("Suggest ideas"))
}

beforeEach(() => {
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.status.mockResolvedValue({ ai: { canWrite: true } })
  h.ideas.mockResolvedValue({
    ideas: [
      idea("1", "Salted coffee"),
      idea("2", "Promo 12/12"),
      idea("3", "Third"),
      idea("4", "Fourth"),
      idea("5", "Fifth"),
    ],
    needsBusinessDescription: false,
  })
  h.draft.mockResolvedValue({
    missingFacts: [],
    variants: [{ provider: "facebook", text: "Written" }],
  })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("ComposerEmptyIdeas", () => {
  test("shows the title and the first 3 ideas", async () => {
    await renderIdeas()

    expect(document.body.textContent).toContain("Not sure what to write?")
    expect(buttons().map((button) => button.textContent)).toEqual([
      expect.stringContaining("Salted coffee"),
      expect.stringContaining("Promo 12/12"),
      expect.stringContaining("Third"),
    ])
  })

  test("asks for no ideas until the seller presses Suggest ideas", async () => {
    await render()

    expect(h.ideas).not.toHaveBeenCalled()
    expect(buttonByText("Suggest ideas")).toBeDefined()

    await press(buttonByText("Suggest ideas"))

    expect(h.ideas).toHaveBeenCalledTimes(1)
  })

  test("asks for nothing and shows nothing without a destination", async () => {
    await render({ destinationIds: [] })

    expect(h.ideas).not.toHaveBeenCalled()
    expect(container.textContent).toBe("")
  })

  test("asks for nothing when the AI cannot write", async () => {
    h.status.mockResolvedValue({ ai: { canWrite: false } })
    await render()

    expect(h.ideas).not.toHaveBeenCalled()
    expect(container.textContent).toBe("")
  })

  test("typing a character hides the block", async () => {
    await render()
    await render({ text: "a" })

    expect(container.textContent).toBe("")
  })

  test("asks with the workspace alone so the Posts page cache is shared", async () => {
    await renderIdeas()

    expect(h.ideas).toHaveBeenCalledWith({ workspaceId: W })
  })

  test("shows skeletons while the ideas load and no cards", async () => {
    h.ideas.mockReturnValue(new Promise(() => undefined))
    await renderIdeas()

    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(container.textContent).not.toContain("Salted coffee")
  })

  test("pressing a card drafts once and hands every channel's text to onFill", async () => {
    await renderIdeas()
    await press(buttonByText("Salted coffee"))

    expect(h.draft).toHaveBeenCalledTimes(1)
    expect(h.draft).toHaveBeenCalledWith(
      expect.objectContaining({
        destinations: ["fb", "ig"],
        idea: expect.objectContaining({ id: "1" }),
        workspaceId: W,
      }),
    )
    expect(h.draft.mock.calls[0]?.[0]).not.toHaveProperty("opening")
    expect(onFill).toHaveBeenCalledWith([
      { provider: "facebook", text: "Written" },
    ])
  })

  test("a late answer after the seller typed does not overwrite the text", async () => {
    let finish: (value: unknown) => void = () => undefined
    h.draft.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await renderIdeas()
    await press(buttonByText("Salted coffee"))
    await render({ text: "my own words" })
    await act(() => {
      finish({
        missingFacts: [],
        variants: [{ provider: "facebook", text: "Written" }],
      })
    })
    await flush()

    expect(onFill).not.toHaveBeenCalled()
  })

  test("a failure says it in plain words and retry sends a fresh key", async () => {
    h.draft.mockRejectedValueOnce(new ORPCError("aiTimeout"))
    await renderIdeas()
    await press(buttonByText("Salted coffee"))

    expect(container.querySelector("[role=alert]")).not.toBeNull()
    expect(container.textContent).not.toMatch(TECHNICAL_TERMS)

    await press(buttonByText("Try again"))

    expect(h.draft).toHaveBeenCalledTimes(2)
    expect(h.draft.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()
    expect(h.draft.mock.calls[1]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
    expect(onFill).toHaveBeenCalledTimes(1)
  })

  test("a failure shows above the cards so another idea can be picked", async () => {
    h.draft.mockRejectedValueOnce(new ORPCError("aiTimeout"))
    await renderIdeas()
    await press(buttonByText("Salted coffee"))

    const alert = container.querySelector("[role=alert]")
    expect(alert).not.toBeNull()
    expect(buttonByText("Promo 12/12")).toBeDefined()
    await press(buttonByText("Promo 12/12"))

    expect(h.draft).toHaveBeenCalledTimes(2)
    expect(h.draft.mock.calls[1]?.[0].idea.id).toBe("2")
    expect(container.querySelector("[role=alert]")).toBeNull()
    expect(onFill).toHaveBeenCalledTimes(1)
  })

  test("a disconnected AI refreshes the AI status", async () => {
    const spy = vi.spyOn(queryClient, "invalidateQueries")
    h.draft.mockRejectedValueOnce(new ORPCError("aiNotConnected"))
    await renderIdeas()
    await press(buttonByText("Salted coffee"))

    expect(spy).toHaveBeenCalledWith({ queryKey: ["ai-status"] })
  })

  test("the cards are at least 44px tall", async () => {
    await renderIdeas()

    expect(buttonByText("Salted coffee")?.className).toContain("min-h-11")
  })
})
