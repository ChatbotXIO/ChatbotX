// @vitest-environment jsdom

import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  chooseFile: null as null | (() => void),
  ideas: vi.fn(),
  pickProduct: null as null | (() => void),
  products: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    productsAPI: {
      listProductsAuthorizedAPI: {
        queryOptions: ({ input }: { input: unknown }) => ({
          queryFn: () => h.products(input),
          queryKey: ["products", input],
        }),
      },
    },
    socialPostsAiAPIs: {
      privateGetPageProfileAPI: {
        queryOptions: ({ input }: { input: unknown }) => ({
          queryFn: () => ({ language: null, languages: [] }),
          queryKey: ["profile", input],
        }),
      },
      privateSuggestIdeasAPI: {
        queryOptions: ({
          input,
          ...rest
        }: {
          input: unknown
          enabled?: boolean
        }) => ({
          ...rest,
          queryFn: () => h.ideas(input),
          queryKey: ["ideas", input],
        }),
      },
    },
  },
}))
vi.mock("@/features/products/components/product-combobox", () => ({
  ProductCombobox: ({
    onChange,
  }: {
    onChange: (id: string | null) => void
  }) => (
    <button onClick={() => onChange("p1")} type="button">
      pick-product
    </button>
  ),
}))
vi.mock("@/features/media-library/components/media-library-trigger", () => ({
  MediaLibraryTrigger: ({
    onSelect,
  }: {
    onSelect: (file: unknown) => void
  }) => (
    <button
      data-testid="library"
      onClick={() =>
        onSelect({
          id: "f1",
          mimeType: "image/png",
          name: "shop.png",
          url: "https://example.com/shop.png",
        })
      }
      type="button"
    >
      library
    </button>
  ),
}))

const { StepIdeas } = await import(
  "../src/features/social-posts-ai/components/guided/step-ideas"
)

const W = "ws-1"
const idea = (n: number, needsInput: string | null = null) => ({
  brief: `brief ${n}`,
  channelPostId: null,
  claims: [],
  id: `i${n}`,
  needsInput,
  productId: null,
  source: "product",
  title: `Idea ${n}`,
})

let container: HTMLDivElement
let root: Root
const onPick = vi.fn()
const onLengthChange = vi.fn()
const onChooseForMe = vi.fn()
const onPickWithoutAi = vi.fn()
const onContinue = vi.fn()

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
// Suggestions are asked for with a press (a paid call); most tests want them.
const render = async (
  canWrite = true,
  ask = canWrite,
  current: PostIdea | null = null,
) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <StepIdeas
            canWrite={canWrite}
            current={current}
            header={null}
            language={null}
            length={null}
            onChooseForMe={onChooseForMe}
            onContinue={onContinue}
            onLanguageChange={vi.fn()}
            onLengthChange={onLengthChange}
            onPick={onPick}
            onPickWithoutAi={onPickWithoutAi}
            workspaceId={W}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
  if (ask) {
    await act(() => button("Suggest ideas")?.click())
    await flush()
  }
}
const button = (text: string) =>
  Array.from(document.body.querySelectorAll("button, a")).find((element) =>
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
  h.ideas.mockReset()
  h.products.mockReset()
  onPick.mockReset()
  onChooseForMe.mockReset()
  onPickWithoutAi.mockReset()
  onContinue.mockReset()
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
})

describe("guided flow step 1", () => {
  test("opening the step asks the AI for nothing until Suggest ideas is pressed", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    await render(true, false)
    expect(h.ideas).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("Idea 1")

    await press(button("Suggest ideas"))
    expect(h.ideas).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain("Idea 1")
  })

  test("the post style is picked here, before the idea press starts the draft", async () => {
    await render(true, false)

    const long = Array.from(document.body.querySelectorAll("label"))
      .find((element) => element.textContent?.trim() === "Long")
      ?.querySelector("input") as HTMLInputElement
    await act(() => long.click())

    expect(onLengthChange).toHaveBeenCalledWith("long")
    expect(
      Array.from(document.body.querySelectorAll("label")).some(
        (element) => element.textContent?.trim() === "Thread",
      ),
    ).toBe(false)
  })

  test("shows four ideas with their source and asks again without those four titles", async () => {
    h.ideas.mockResolvedValue({
      ideas: [1, 2, 3, 4, 5].map((n) => idea(n)),
      needsBusinessDescription: false,
    })
    await render()
    expect(document.body.textContent).toContain("Idea 4")
    expect(document.body.textContent).not.toContain("Idea 5")
    expect(document.body.textContent).toContain("From a product")
    // The same call the Posts page box makes: its cache and the server's replay are shared.
    expect(h.ideas).toHaveBeenCalledWith({ workspaceId: W })

    await press(button("See other ideas"))
    expect(h.ideas).toHaveBeenLastCalledWith(
      expect.objectContaining({
        excludeTitles: ["Idea 1", "Idea 2", "Idea 3", "Idea 4"],
      }),
    )
  })

  test("Try again after a failure sends a new key, the first call sends none", async () => {
    h.ideas.mockRejectedValueOnce(new Error("down"))
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    await render()
    expect(h.ideas.mock.calls[0]?.[0].idempotencyKey).toBeUndefined()
    await press(button("Try again"))
    expect(h.ideas.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
  })

  test("Create a post for me hands over to the flow", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    await render()
    await press(button("Create a post for me"))
    expect(onChooseForMe).toHaveBeenCalledTimes(1)
  })

  test("back on step 1 it shows the idea in use and goes on with it", async () => {
    await render(true, false, idea(7) as PostIdea)

    expect(container.textContent).toContain("Current idea")
    expect(container.textContent).toContain("Idea 7")
    await press(button("Next: write the post"))
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
  })

  test("skipping the question sheet continues with the idea as it is", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1, "What discount?")],
      needsBusinessDescription: false,
    })
    await render()
    await press(button("Idea 1"))
    await press(button("Skip"))
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({
      id: "i1",
      needsInput: "What discount?",
    })
  })

  test("the seller's own idea becomes an idea whose id follows its words", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    await render()
    const ask = async (text: string) => {
      await press(button("My idea"))
      const input = document.body.querySelector(
        "input[aria-label='Your idea']",
      ) as HTMLInputElement
      await act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, text)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await press(button("Write the post"))
    }
    await ask("Salt coffee")
    await ask("Iced tea")
    const [first, second] = onPick.mock.calls.map((call) => call[0])
    expect(first.title).toBe("Salt coffee")
    expect(first.id).not.toBe(second.id)
  })

  test("a picked library image asks what the post is about and travels with the idea", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    await render()
    await act(() =>
      (
        document.body.querySelector("[data-testid=library]") as HTMLElement
      ).click(),
    )
    const input = document.body.querySelector(
      "input[aria-label='Your idea']",
    ) as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "New shop")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(button("Write the post"))
    expect(onPick.mock.calls[0]?.[1]).toMatchObject({ id: "f1" })
  })

  test("a picked product becomes a product idea", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1)],
      needsBusinessDescription: false,
    })
    h.products.mockResolvedValue({
      data: [{ id: "p1", name: "Salt coffee" }],
      pageCount: 1,
    })
    await render()
    await press(button("pick-product"))
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({
      productId: "p1",
      title: "Salt coffee",
    })
  })

  test("asks what the page sells instead of showing empty cards", async () => {
    h.ideas.mockResolvedValue({ ideas: [], needsBusinessDescription: true })
    await render()
    expect(document.body.textContent).toContain("What is your page about?")
    expect(button("Idea")).toBeUndefined()
  })

  test("an AI error keeps the retry button and the own-idea buttons", async () => {
    h.ideas.mockRejectedValue(new Error("down"))
    await render()
    expect(button("Try again")).toBeDefined()
    expect(button("My idea")).toBeDefined()
  })

  test("an idea that needs a fact asks first and sends the answer in its brief", async () => {
    h.ideas.mockResolvedValue({
      ideas: [idea(1, "What discount?")],
      needsBusinessDescription: false,
    })
    await render()
    await press(button("Idea 1"))
    expect(onPick).not.toHaveBeenCalled()
    const input = document.body.querySelector(
      "input[aria-label='What discount?']",
    ) as HTMLInputElement
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "Buy 1 get 1")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await press(button("Write the post"))
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({
      brief: "brief 1\nWhat discount?: Buy 1 get 1",
      needsInput: null,
    })
  })

  test("without an AI it shows how to connect, calls no suggestion and keeps the own-idea buttons", async () => {
    await render(false)
    expect(h.ideas).not.toHaveBeenCalled()
    expect(button("Connect AI")).toBeDefined()
    expect(button("My idea")).toBeDefined()
    expect(button("Create a post for me")).toBeUndefined()
  })
})
