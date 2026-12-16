// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ComposerState } from "../src/features/social-posts/lib/composer-state"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  snippets: [] as { content: string; id: string; kind: string }[],
  canWrite: { current: true },
  generate: vi.fn(),
  toast: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateListPostSnippetsAPI: {
        queryOptions: () => ({
          queryFn: () => ({ items: h.snippets }),
          queryKey: ["snippets"],
        }),
      },
    },
    socialPostsAiAPIs: {
      privateGeneratePostTextAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.generate(input),
        }),
      },
    },
  },
}))
vi.mock("@/features/social-posts-ai/hooks/use-ai-choices", () => ({
  useAiChoices: () => ({
    data: {
      write: { current: h.canWrite.current ? { label: "OpenAI" } : null },
    },
  }),
}))
vi.mock("@/features/social-posts-ai/components/ai-in-use-line", () => ({
  AiInUseLine: () => <p>in use</p>,
}))
vi.mock(
  "@/features/workspaces/provider/workspace-settings-access-provider",
  () => ({ useCanManageWorkspaceSettings: () => true }),
)
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: h.toast }))

const { ComposerAiChips } = await import(
  "../src/features/social-posts-ai/components/composer-ai-chips"
)

const W = "ws-1"
const TECHNICAL_TERMS = /provider|model|integration/i
const ORIGINAL = "ca phe muoi ngon lam"
const A = "Cà phê muối ngon lắm luôn."
const B = "Chưa thử cà phê muối thì ghé quán liền đi."

const target = (destinationId: string) => ({
  contentType: null,
  customised: false,
  destinationId,
  firstComment: "",
  media: null,
  options: {},
  parts: [],
  scheduledAt: null,
  text: "",
})
const stateWith = (text: string, ids: string[]): ComposerState => ({
  linkUrl: "",
  media: [],
  signatureId: null,
  targets: ids.map(target),
  text,
  topics: [],
})
const providers = new Map<string, "facebook" | "instagram">([
  ["fb", "facebook"],
  ["ig", "instagram"],
  ["fb2", "facebook"],
])

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()
const onAiFilled = vi.fn()
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (state: ComposerState, aiFilled = false) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <ComposerAiChips
            aiFilled={aiFilled}
            destinationProviders={providers}
            disabled={false}
            language={null}
            onAiFilled={onAiFilled}
            onChange={onChange}
            state={state}
            workspaceId={W}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}
const byText = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text,
  )
// A closed dialog may stay in the DOM while it animates out.
const dialogOpen = () =>
  document.querySelector("[role=dialog]")?.hasAttribute("data-open") ?? false
const press = async (text: string) => {
  const button = byText(text)
  if (!button) {
    throw new Error(`no button "${text}"`)
  }
  await act(() => button.click())
  await flush()
}

beforeEach(() => {
  localStorage.clear()
  h.canWrite.current = true
  h.generate.mockResolvedValue({
    hashtags: [],
    variants: [
      { limit: null, provider: null, text: A, truncated: false },
      { limit: null, provider: null, text: B, truncated: false },
    ],
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
  vi.clearAllMocks()
})

describe("contextual AI chips", () => {
  test("show the two chips with text, and the per channel chip only from two destinations", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    expect(byText("Write it better")).toBeDefined()
    expect(byText("Change the opening")).toBeDefined()
    expect(byText("Adjust per channel")).toBeUndefined()

    await render(stateWith(ORIGINAL, ["fb", "ig"]))
    expect(byText("Adjust per channel")).toBeDefined()
  })

  test("two destinations on one network have nothing to adjust per channel", async () => {
    await render(stateWith(ORIGINAL, ["fb", "fb2"]))
    expect(byText("Write it better")).toBeDefined()
    expect(byText("Adjust per channel")).toBeUndefined()
  })

  test("nothing shows without text", async () => {
    await render(stateWith("  ", ["fb"]))
    expect(byText("Write it better")).toBeUndefined()
  })

  test("without an AI a press says how to connect one, and no call is made", async () => {
    h.canWrite.current = false
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")

    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      messages.composer.aiErrors.notConnected,
    )
    expect(h.generate).not.toHaveBeenCalled()
  })
})

describe("AI sheet", () => {
  test("pressing Write it better makes one rewrite call for two versions and shows both", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")

    expect(h.generate).toHaveBeenCalledTimes(1)
    const sent = h.generate.mock.calls[0]?.[0]
    expect(sent).toMatchObject({
      destinationIds: ["fb"],
      mode: "rewrite",
      text: ORIGINAL,
      variants: 2,
      workspaceId: W,
    })
    expect(sent.perNetwork).toBeUndefined()
    expect(sent.idempotencyKey).toBeTruthy()
    const dialog = document.querySelector("[role=dialog]")
    expect(dialog?.textContent).toContain("You wrote")
    expect(dialog?.textContent).toContain(ORIGINAL)
    expect(dialog?.textContent).toContain(A)
    expect(dialog?.textContent).toContain(B)
  })

  test("shows only skeletons while the call runs", async () => {
    let finish: (value: unknown) => void = () => undefined
    h.generate.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")

    const dialog = document.querySelector("[role=dialog]")
    expect(dialog?.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(dialog?.textContent).not.toContain(A)
    act(() => {
      finish({ hashtags: [], variants: [] })
    })
  })

  test("Options is collapsed, holds tone and emoji and remembers them per workspace", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    const toggle = byText("Options") as HTMLButtonElement
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(document.querySelector("[role=dialog] select")).toBeNull()

    await act(() => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const select = document.querySelector(
      "[role=dialog] select",
    ) as HTMLSelectElement
    await act(() => {
      select.value = "playful"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(
      JSON.parse(localStorage.getItem(`chatbotx:post-ai:${W}`) ?? "{}").tone,
    ).toBe("playful")
    // Changing an option makes no call.
    expect(h.generate).toHaveBeenCalledTimes(1)
  })

  test("Use this version replaces the text, marks it AI-filled, and Undo restores the original", async () => {
    await render(stateWith(ORIGINAL, ["fb"]), false)
    await press("Write it better")
    await press("Use this version")

    const applied = onChange.mock.calls[0]?.[0]
    expect(applied.text).toBe(A)
    expect(onAiFilled).toHaveBeenCalledWith(true)
    expect(dialogOpen()).toBe(false)
    const [, options] = h.toast.mock.calls[0] ?? []
    expect(options.action.label).toBe("Undo")

    act(() => options.action.onClick())
    expect(onChange.mock.calls.at(-1)?.[0].text).toBe(ORIGINAL)
    expect(onAiFilled).toHaveBeenLastCalledWith(false)
  })

  test("Undo puts back an AI-filled mark that was already on", async () => {
    await render(stateWith(ORIGINAL, ["fb"]), true)
    await press("Write it better")
    await press("Use this version")
    const [, options] = h.toast.mock.calls[0] ?? []
    act(() => options.action.onClick())
    expect(onAiFilled).toHaveBeenLastCalledWith(true)
  })

  test("choosing the second version uses that one", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    await press(B)
    await press("Use this version")
    expect(onChange.mock.calls[0]?.[0].text).toBe(B)
  })

  test("Keep my version closes with the text unchanged", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    await press("Keep my version")
    expect(onChange).not.toHaveBeenCalled()
    expect(h.toast).not.toHaveBeenCalled()
    expect(dialogOpen()).toBe(false)
  })

  test("a result that arrives after the sheet was closed changes nothing", async () => {
    let finish: (value: unknown) => void = () => undefined
    h.generate.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    await press("Keep my version")
    act(() => {
      finish({
        hashtags: [],
        variants: [{ limit: null, provider: null, text: A, truncated: false }],
      })
    })
    await flush()
    expect(onChange).not.toHaveBeenCalled()
    expect(dialogOpen()).toBe(false)
  })

  test("Another version and the quick chips each make one call with a fresh key; the refinements work on the chosen version", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    await press("Another version")
    await press(B)
    await press("Shorter")
    await press("More playful")
    h.generate.mockResolvedValueOnce({
      hashtags: ["#cafe", "#muoi"],
      variants: [],
    })
    await press("Add hashtags")

    expect(h.generate).toHaveBeenCalledTimes(5)
    const calls = h.generate.mock.calls.map(([input]) => input)
    expect(new Set(calls.map((call) => call.idempotencyKey)).size).toBe(5)
    expect(calls[1]).toMatchObject({
      mode: "rewrite",
      previous: [ORIGINAL, A, B],
      text: ORIGINAL,
    })
    expect(calls[2]).toMatchObject({ mode: "shorten", text: B })
    expect(calls[3]).toMatchObject({ mode: "tone", text: A, tone: "playful" })
    // Hashtags: the words are not rewritten, only the tags are added to the chosen version.
    expect(calls[4]).toMatchObject({ mode: "hashtags", text: A })
    const dialog = document.querySelector("[role=dialog]")
    expect(dialog?.textContent).toContain(`${A} #cafe #muoi`)
    await press("Use this version")
    expect(onChange.mock.calls[0]?.[0].text).toBe(`${A} #cafe #muoi`)
  })

  test("Change the opening asks only for new first sentences of the seller's text", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Change the opening")

    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.generate.mock.calls[0]?.[0]).toMatchObject({
      focus: "opening",
      mode: "rewrite",
      previous: [ORIGINAL],
      text: ORIGINAL,
      variants: 2,
    })
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      "Change the opening",
    )
  })

  test("the opening sheet offers no whole-text rewrite: only Another version and tags", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Change the opening")

    expect(byText("Shorter")).toBeUndefined()
    expect(byText("More playful")).toBeUndefined()
    await press("Another version")
    expect(h.generate.mock.calls.map(([input]) => input.focus)).toEqual([
      "opening",
      "opening",
    ])
  })

  test("a tag already in the text, as a whole word, is not added again", async () => {
    h.generate.mockResolvedValueOnce({
      hashtags: [],
      variants: [
        { limit: null, provider: null, text: "Sale #sale", truncated: false },
        { limit: null, provider: null, text: B, truncated: false },
      ],
    })
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    h.generate.mockResolvedValueOnce({
      hashtags: ["#sale", "#salesday"],
      variants: [],
    })
    await press("Add hashtags")
    await press("Use this version")
    expect(onChange.mock.calls[0]?.[0].text).toBe("Sale #sale #salesday")
  })

  test("the sheet says when text written for individual pages will be replaced", async () => {
    const own = stateWith(ORIGINAL, ["fb", "ig"])
    own.targets[1] = {
      ...own.targets[1],
      customised: true,
      text: "own",
    } as never
    await render(own)
    await press("Write it better")
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      "also replaced",
    )

    await press("Keep my version")
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    expect(document.querySelector("[role=dialog]")?.textContent).not.toContain(
      "also replaced",
    )
  })

  test("a failure reads in plain words and retrying sends a new key", async () => {
    h.generate.mockRejectedValueOnce(
      new ORPCError("aiProviderError", { status: 502 }),
    )
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")

    const alert = document.querySelector("[role=alert]")
    expect(alert?.textContent).toContain("We could not write the post")
    expect(alert?.textContent).not.toMatch(TECHNICAL_TERMS)
    await press("Try again")
    expect(h.generate).toHaveBeenCalledTimes(2)
    expect(h.generate.mock.calls[0]?.[0].idempotencyKey).not.toBe(
      h.generate.mock.calls[1]?.[0].idempotencyKey,
    )
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(A)
  })

  test("Adjust per channel asks for a version per channel and applies all of them", async () => {
    h.generate.mockResolvedValue({
      hashtags: [],
      variants: [
        { limit: null, provider: "facebook", text: A, truncated: false },
        { limit: null, provider: "instagram", text: B, truncated: false },
      ],
    })
    await render(stateWith(ORIGINAL, ["fb", "ig"]))
    await press("Adjust per channel")

    expect(h.generate.mock.calls[0]?.[0]).toMatchObject({
      destinationIds: ["fb", "ig"],
      perNetwork: true,
      providers: ["facebook", "instagram"],
    })
    // One version per channel is shown, not chosen between.
    expect(byText(B)).toBeUndefined()
    expect(byText("Add hashtags")).toBeUndefined()
    await press("Use this version")
    const applied = onChange.mock.calls[0]?.[0]
    // The first page follows the shared text, so a later edit of it reaches it.
    expect(applied.text).toBe(A)
    expect(applied.targets.map((item: { text: string }) => item.text)).toEqual([
      "",
      B,
    ])
  })

  test("a saved post's signature is not rewritten and stays at the end", async () => {
    h.snippets = [{ content: "— Shop A", id: "s1", kind: "signature" }]
    await render(stateWith(`${ORIGINAL}\n\n— Shop A`, ["fb"]))
    await flush()
    await press("Write it better")

    expect(JSON.stringify(h.generate.mock.calls[0]?.[0])).not.toContain(
      "Shop A",
    )
    await press("Use this version")
    expect(onChange.mock.calls[0]?.[0].text).toBe(`${A}\n\n— Shop A`)
    h.snippets = []
  })

  test("the sheet is a bottom sheet on a phone and a centred dialog from sm up", async () => {
    await render(stateWith(ORIGINAL, ["fb"]))
    await press("Write it better")
    const dialog = document.querySelector("[role=dialog]")
    expect(dialog?.className).toContain("bottom-0")
    expect(dialog?.className).toContain("sm:max-w-4xl")
  })
})
