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
  create: vi.fn(),
  destinations: vi.fn(),
  drafts: vi.fn(),
  ideas: vi.fn(),
  latest: vi.fn(),
  profile: vi.fn(),
  push: vi.fn(),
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
    publishDestinationsAPIs: {
      privateListPublishDestinationsAPI: query("destinations", () =>
        h.destinations(),
      ),
    },
    socialPostsAiAPIs: {
      privateCreateDraftPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.create(input),
        }),
      },
      privateGetPageProfileAPI: query("profile", () => h.profile()),
      privateGetStatusAPI: query("ai-status", () => h.status()),
      privateSuggestIdeasAPI: query("ideas", (input) => h.ideas(input)),
    },
    socialPostsAPIs: {
      privateCountSocialPostsAPI: { key: () => ["count"] },
      privateDeleteSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => options,
      },
      // Two lists read this procedure: the in-progress guided drafts and the
      // latest post (default pages). Each gets its own data, so one test's
      // latest post never shows up as a draft in progress.
      privateListSocialPostsAPI: query("list", (input) =>
        (input as { aiStudio?: string }).aiStudio === "guided"
          ? h.drafts()
          : h.latest(),
      ),
    },
  },
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }))
vi.mock("../src/features/social-posts/components/destination-picker", () => ({
  DestinationPicker: ({
    onToggle,
    scrollRows,
    selectedIds,
  }: {
    onToggle: (id: string) => void
    scrollRows?: boolean
    selectedIds: ReadonlySet<string>
  }) => (
    <div data-scroll-rows={String(scrollRows === true)}>
      {["fb", "ig", "th"].map((id) => (
        <button
          aria-pressed={selectedIds.has(id)}
          key={id}
          onClick={() => onToggle(id)}
          type="button"
        >{`dest-${id}`}</button>
      ))}
    </div>
  ),
}))

const { PostPromptBox } = await import(
  "../src/features/social-posts-ai/components/post-prompt-box"
)

const W = "ws-1"
const OVERSIZED = /\bw-full\b|\bh-1[0-9]\b|\bmin-h-1/
const TECHNICAL_TERMS = /integration|model|provider/i
const destination = (id: string, state = "ready") => ({
  avatar: null,
  id,
  name: id,
  provider: "facebook",
  state,
})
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

const render = async (readOnly = false) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <PostPromptBox readOnly={readOnly} workspaceId={W} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
}
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttonByText = (text: string) =>
  Array.from(document.body.querySelectorAll("button, a")).find(
    (element) => element.textContent?.trim() === text,
  ) as HTMLElement | undefined
// An idea card also names where the idea came from, so it is found by its title.
const ideaCard = (title: string) =>
  Array.from(document.body.querySelectorAll("button")).find((element) =>
    element.textContent?.includes(title),
  ) as HTMLElement | undefined
const box = () => document.body.querySelector("textarea") as HTMLTextAreaElement
const type = async (value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set
  await act(() => {
    setter?.call(box(), value)
    box().dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const focusBox = async () => {
  await act(() => box().focus())
  await flush()
}
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}
// The page buttons only: the language chips are pressed too.
const pressed = () =>
  Array.from(document.body.querySelectorAll("button[aria-pressed=true]"))
    .map((element) => element.textContent)
    .filter((text) => text?.startsWith("dest-"))
const pressedLanguage = () =>
  Array.from(document.body.querySelectorAll("button[aria-pressed=true]"))
    .map((element) => element.textContent)
    .filter((text) => !text?.startsWith("dest-"))

beforeEach(() => {
  sessionStorage.clear()
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.destinations.mockResolvedValue({
    items: [
      {
        destinations: [destination("fb"), destination("ig"), destination("th")],
        provider: "facebook",
      },
    ],
  })
  h.status.mockResolvedValue({ ai: { canWrite: true } })
  h.latest.mockResolvedValue({ items: [] })
  h.drafts.mockResolvedValue({ items: [] })
  h.ideas.mockResolvedValue({
    ideas: [
      idea("1", "Salted coffee"),
      idea("2", "Promo 12/12"),
      idea("3", "Third"),
    ],
    needsBusinessDescription: false,
  })
  h.create.mockResolvedValue({ mediaJobId: "9", socialPostId: "55" })
  h.profile.mockResolvedValue({
    language: "Vietnamese",
    languages: ["English", "Thai"],
  })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("PostPromptBox", () => {
  test("with one channel there is no channel row to choose from, only its pages", async () => {
    await render()

    expect(buttonByText("Facebook")).toBeUndefined()
    expect(pressed()).toEqual(["dest-fb", "dest-ig", "dest-th"])
  })

  test("shows one box and one primary button, with every ready destination selected by default", async () => {
    await render()

    expect(document.body.querySelectorAll("textarea")).toHaveLength(1)
    expect(buttonByText("Create post")).toBeDefined()
    expect(pressed()).toEqual(["dest-fb", "dest-ig", "dest-th"])
  })

  test("the Create post button is a standard Button, never a full-width or oversized bar", async () => {
    await render()

    const className = buttonByText("Create post")?.className ?? ""
    expect(className).not.toMatch(OVERSIZED)
    expect(className).toContain("h-8")
  })

  test("the card's footer holds only Create post: the other ways are in the page's switch", async () => {
    await render()

    expect(buttonByText("Step by step with AI")).toBeUndefined()
    expect(buttonByText("Write it myself")).toBeUndefined()
    expect(buttonByText("More")).toBeUndefined()
    expect(buttonByText("Create post")?.className).not.toMatch(OVERSIZED)
  })

  test("the placeholder gives a generic example, not one shop's product", async () => {
    await render()

    expect(box().placeholder).toBe(
      "What do you want to post? For example: a new product, a promotion, a useful tip",
    )
  })

  test("the destinations of the latest post are the default when it has any", async () => {
    h.latest.mockResolvedValue({
      items: [{ targets: [{ destination: { id: "ig" } }] }],
    })

    await render()
    // Every list settles first: the latest post must not reach the drafts in progress.
    await flush()

    expect(pressed()).toEqual(["dest-ig"])
    expect(h.drafts).toHaveBeenCalledTimes(1)
  })

  test("with nothing selected the button is disabled and says why", async () => {
    await render()
    for (const id of ["fb", "ig", "th"]) {
      await press(buttonByText(`dest-${id}`))
    }

    const button = buttonByText("Select at least one page") as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  test("opening the page or focusing the box asks for no suggestion; Suggest ideas does, once", async () => {
    await render()

    await focusBox()
    expect(h.ideas).not.toHaveBeenCalled()
    await press(buttonByText("Suggest ideas"))

    expect(h.ideas).toHaveBeenCalledTimes(1)
    expect(buttonByText("Suggest ideas")).toBeUndefined()
  })

  test("focusing a box that already has a sentence asks for none", async () => {
    await render()
    await type("cà phê")

    await focusBox()

    expect(h.ideas).not.toHaveBeenCalled()
  })

  test("at most two suggestions are shown, and tapping one fills the box without creating", async () => {
    await render()
    await press(buttonByText("Suggest ideas"))

    expect(ideaCard("Salted coffee")).toBeDefined()
    expect(ideaCard("Promo 12/12")).toBeDefined()
    expect(ideaCard("Third")).toBeUndefined()

    await press(ideaCard("Promo 12/12"))

    expect(box().value).toBe("Promo 12/12")
    expect(h.create).not.toHaveBeenCalled()
  })

  test("no suggestion is shown when the page has nothing to build from", async () => {
    h.ideas.mockResolvedValue({ ideas: [], needsBusinessDescription: true })

    await render()
    await press(buttonByText("Suggest ideas"))

    expect(buttonByText("Salted coffee")).toBeUndefined()
    expect(box()).toBeDefined()
  })

  test("creates the post from the sentence and opens it, with one idempotency key", async () => {
    await render()
    await type("giới thiệu cà phê muối")

    await press(buttonByText("Create post"))

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({
      destinations: ["fb", "ig", "th"],
      prompt: "giới thiệu cà phê muối",
      workspaceId: W,
    })
    expect(h.create.mock.calls[0]?.[0].idempotencyKey).toEqual(
      expect.any(String),
    )
    expect(h.push).toHaveBeenCalledWith("/space/ws-1/posts/55/edit")
  })

  test("the language is the page's until the seller picks one, and then every call sends it", async () => {
    await render()
    await flush()
    expect(pressedLanguage()).toEqual(["Page language (Vietnamese)"])
    await press(buttonByText("Create post"))
    expect(h.create.mock.calls[0]?.[0].language).toBeUndefined()

    await press(buttonByText("Thai"))
    expect(pressedLanguage()).toEqual(["Thai"])
    await press(buttonByText("Suggest ideas"))
    await press(buttonByText("Create post"))

    expect(h.ideas.mock.calls[0]?.[0]).toMatchObject({ language: "th" })
    expect(h.create.mock.calls[1]?.[0]).toMatchObject({ language: "th" })
  })

  test("a language asked for in the sentence is preselected, and a chip the seller picks is not overridden by more typing", async () => {
    await render()

    await type("write about coffee in English")
    expect(pressedLanguage()).toEqual(["English"])

    await press(buttonByText("Thai"))
    await type("write about coffee in English please")
    expect(pressedLanguage()).toEqual(["Thai"])

    await type("viết bài bằng tiếng Nhật")
    expect(pressedLanguage()).toEqual(["Japanese"])
    await press(buttonByText("Create post"))
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({ language: "ja" })
  })

  test("an empty box is accepted and sends no sentence", async () => {
    await render()

    await press(buttonByText("Create post"))

    expect(h.create.mock.calls[0]?.[0].prompt).toBeUndefined()
  })

  test("while the post is made the button is disabled and a second press creates nothing", async () => {
    let finish: (value: unknown) => void = () => undefined
    h.create.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await render()

    await press(buttonByText("Create post"))
    const busy = buttonByText("Preparing your post…") as HTMLButtonElement
    await press(busy)

    expect(busy.disabled).toBe(true)
    expect(h.create).toHaveBeenCalledTimes(1)
    await act(async () => finish({ mediaJobId: null, socialPostId: "55" }))
  })

  test("a failure shows one sentence and Try again, keeps the sentence, and the retry reuses the key", async () => {
    h.create.mockRejectedValueOnce(
      new ORPCError("aiTimeout", { message: "slow", status: 504 }),
    )
    await render()
    await type("cà phê")

    await press(buttonByText("Create post"))

    expect(document.body.textContent).toContain(
      "We could not write the post. Try again.",
    )
    expect(box().value).toBe("cà phê")
    await press(buttonByText("Try again"))

    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.create.mock.calls[1]?.[0].idempotencyKey).toBe(
      h.create.mock.calls[0]?.[0].idempotencyKey,
    )
    expect(h.push).toHaveBeenCalledTimes(1)
  })

  test("an empty box on a page the AI knows too little about asks for a sentence, not Try again", async () => {
    h.create.mockRejectedValueOnce(
      new ORPCError("needsBusinessDescription", { message: "x", status: 422 }),
    )
    await render()

    await press(buttonByText("Create post"))

    expect(document.body.textContent).toContain(
      "There is too little about this page for AI to choose a topic. Type what you want to post.",
    )
    expect(buttonByText("Try again")).toBeUndefined()
  })

  test("a broken AI connection offers Open Integrations, not Try again", async () => {
    h.create.mockRejectedValueOnce(
      new ORPCError("aiNeedsReconfiguration", { message: "x", status: 409 }),
    )
    await render()
    await type("cà phê")

    await press(buttonByText("Create post"))

    expect(document.body.textContent).toContain(
      "The AI was refused: its key is invalid, or its account has no credit or reached a spend limit. Check it in Integrations.",
    )
    expect(buttonByText("Try again")).toBeUndefined()
    expect(
      (buttonByText("Open Integrations") as HTMLAnchorElement).getAttribute(
        "href",
      ),
    ).toBe("/space/ws-1/settings/integrations")
  })

  test("the error goes away when the sentence or the pages change", async () => {
    h.create.mockRejectedValue(
      new ORPCError("aiTimeout", { message: "slow", status: 504 }),
    )
    await render()
    await press(buttonByText("Create post"))
    expect(document.body.textContent).toContain("We could not write the post")

    await type("new sentence")
    expect(document.body.textContent).not.toContain(
      "We could not write the post",
    )

    await press(buttonByText("Create post"))
    expect(document.body.textContent).toContain("We could not write the post")
    await press(buttonByText("dest-fb"))

    expect(document.body.textContent).not.toContain(
      "We could not write the post",
    )
  })

  test("the page row scrolls sideways on the Posts page", async () => {
    await render()

    expect(
      document.body.querySelector("[data-scroll-rows=true]"),
    ).not.toBeNull()
  })

  test("an expired plan is said plainly, and no technical term shows", async () => {
    h.create.mockRejectedValueOnce(
      new ORPCError("trialExpired", { message: "expired", status: 403 }),
    )
    await render()

    await press(buttonByText("Create post"))

    expect(document.body.textContent).toContain(
      "The plan or trial of this workspace has expired.",
    )
    expect(document.body.textContent).not.toMatch(TECHNICAL_TERMS)
  })

  test("a changed sentence gets a new key", async () => {
    h.create.mockRejectedValueOnce(
      new ORPCError("aiTimeout", { message: "slow", status: 504 }),
    )
    await render()
    await type("one")
    await press(buttonByText("Create post"))

    await type("two")
    await press(buttonByText("Create post"))

    expect(h.create.mock.calls[1]?.[0].idempotencyKey).not.toBe(
      h.create.mock.calls[0]?.[0].idempotencyKey,
    )
  })

  test("with no AI connected the box is replaced by a card and no suggestion is asked for", async () => {
    h.status.mockResolvedValue({ ai: { canWrite: false } })

    await render()

    expect(document.body.textContent).toContain(
      "Connect AI to create a post from one sentence",
    )
    expect(box()).toBeNull()
    expect(
      (buttonByText("Connect AI") as HTMLAnchorElement).getAttribute("href"),
    ).toBe("/space/ws-1/settings/integrations")
    expect(
      (buttonByText("Write a post myself") as HTMLAnchorElement).getAttribute(
        "href",
      ),
    ).toBe("/space/ws-1/posts/create?mode=write")
    expect(h.ideas).not.toHaveBeenCalled()
  })

  test("with no page connected the box is replaced by a card that leads to Connect", async () => {
    h.destinations.mockResolvedValue({ items: [] })

    await render()

    expect(document.body.textContent).toContain(
      "You have not connected a page to post to",
    )
    expect(
      (buttonByText("Connect a page") as HTMLAnchorElement).getAttribute(
        "href",
      ),
    ).toBe("/space/ws-1/posts/connect")
    expect(h.ideas).not.toHaveBeenCalled()
  })

  test("what was typed is still there after coming back", async () => {
    await render()
    await type("cà phê muối")
    await act(() => root.unmount())
    root = createRoot(container)

    await render()

    expect(box().value).toBe("cà phê muối")
  })

  test("while loading only skeletons show, never a card", async () => {
    h.status.mockReturnValue(new Promise(() => undefined))

    await act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider locale="en" messages={messages}>
            <PostPromptBox workspaceId={W} />
          </NextIntlClientProvider>
        </QueryClientProvider>,
      )
    })
    await flush()

    expect(document.body.textContent).toBe("")
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull()
  })

  test("while suggestions load the screen says so, and no card shows yet", async () => {
    h.ideas.mockReturnValue(new Promise(() => undefined))
    await render()

    await press(buttonByText("Suggest ideas"))

    expect(document.body.textContent).toContain("Suggesting ideas…")
    expect(document.body.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(document.body.textContent).not.toContain("Salted coffee")
  })

  test("an answer with no ideas leaves the button to ask again", async () => {
    h.ideas.mockResolvedValue({ ideas: [], needsBusinessDescription: false })
    await render()
    await press(buttonByText("Suggest ideas"))

    expect(buttonByText("Suggest ideas")).toBeDefined()

    h.ideas.mockResolvedValue({
      ideas: [idea("1", "Salted coffee")],
      needsBusinessDescription: false,
    })
    await press(buttonByText("Suggest ideas"))

    expect(h.ideas).toHaveBeenCalledTimes(2)
    expect(ideaCard("Salted coffee")).toBeDefined()
  })

  test("a failed suggestion says so and offers Try again", async () => {
    h.ideas.mockRejectedValue(new Error("boom"))
    await render()
    await press(buttonByText("Suggest ideas"))

    expect(document.body.querySelector("[role=alert]")).not.toBeNull()
    expect(buttonByText("Try again")).toBeDefined()
  })

  test("a blocked workspace can look but not create", async () => {
    await render(true)
    expect(h.ideas).not.toHaveBeenCalled()

    expect(box().disabled).toBe(true)
    expect((buttonByText("Create post") as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  test("a loading error offers Try again", async () => {
    h.status.mockRejectedValue(new Error("boom"))

    await render()

    expect(document.body.textContent).toContain(
      messages.messages.errorLoadingData,
    )
    expect(buttonByText("Try again")).toBeDefined()
  })
})
