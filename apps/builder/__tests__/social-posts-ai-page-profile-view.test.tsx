// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  handlers: {} as Record<string, (event: unknown) => void>,
  destinations: vi.fn(),
  profile: vi.fn(),
  rebuild: vi.fn(),
  toast: vi.fn(),
  update: vi.fn(),
  canWrite: true,
}))

const query = (name: string, run: (input: unknown) => unknown) => ({
  key: () => [name],
  queryOptions: ({ input, ...rest }: { input: unknown }) => ({
    ...rest,
    queryFn: () => run(input),
    queryKey: [name, input],
  }),
})
const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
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
      privateGetPageProfileAPI: query("page-profile", (input) =>
        h.profile(input),
      ),
      privateGetStatusAPI: query("ai-status", () => ({
        ai: { canWrite: h.canWrite },
      })),
      privateRebuildPageProfileAPI: mutation((input) => h.rebuild(input)),
      privateUpdatePageProfileAPI: mutation((input) => h.update(input)),
    },
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock("sonner", () => ({ toast: h.toast }))
vi.mock("@/features/realtime/use-workspace-realtime-events", () => ({
  useWorkspaceRealtimeEvents: (
    handlers: Record<string, (event: unknown) => void>,
  ) => {
    h.handlers = handlers
  },
}))

const { PageProfileView } = await import(
  "../src/features/social-posts-ai/components/page-profile-view"
)

const W = "ws-1"
const BUILT_AT = new Date("2026-12-04T10:00:00.000Z")
const field = (value: string, sources: string[] = ["posts"]) => ({
  editedByUser: false,
  sources,
  value,
})
const profile = (over: Record<string, unknown> = {}) => ({
  builtAt: BUILT_AT,
  commonQuestions: { sources: ["comments"], value: ["Do you ship?", "Price?"] },
  contact: field("[ADDRESS] · [HOURS]", ["facts"]),
  destinationId: "d1",
  instructions: ["No emoji", "Always give the address"],
  language: "en",
  sells: field("Salted coffee", ["facts", "posts"]),
  status: "ready",
  voice: field("Friendly, short sentences"),
  ...over,
})

let container: HTMLDivElement
let root: Root
let queryClient: ReturnType<typeof makeQueryClient>

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const render = async (
  props: { destinationId?: string; readOnly?: boolean } = {},
) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <PageProfileView workspaceId={W} {...props} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  // The profile is asked for once the destinations are known: two rounds.
  await flush()
  await flush()
}
const text = () => document.body.textContent ?? ""
const buttons = (label: string) =>
  Array.from(document.body.querySelectorAll("button, a")).filter(
    (element) => element.textContent?.trim() === label,
  ) as HTMLElement[]
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}
const type = async (element: Element | null, value: string) => {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  await act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value)
    element?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  queryClient = makeQueryClient()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.destinations.mockResolvedValue({
    items: [
      {
        destinations: [{ id: "d1", name: "Cafe", provider: "facebook" }],
        provider: "facebook",
      },
    ],
  })
  h.profile.mockResolvedValue(profile())
  h.update.mockResolvedValue(profile())
  h.rebuild.mockResolvedValue({ queued: true })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("PageProfileView", () => {
  test("the header is the title, with no breadcrumb or back arrow: the Settings menu leads here", async () => {
    await render()

    expect(document.querySelector("h1")?.textContent).toBe(
      "What AI understands about your page",
    )
    expect(document.querySelector("nav[aria-label=breadcrumb]")).toBeNull()
    expect(document.querySelector('a[aria-label="Back"]')).toBeNull()
  })

  test("while the profile loads it shows the skeleton only, never a field or an empty text", async () => {
    h.profile.mockReturnValue(new Promise(() => undefined))

    await render()

    expect(document.body.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(text()).not.toContain("What your page is about")
    expect(text()).not.toContain("Nothing found yet")
    expect(buttons("Read the page again")).toHaveLength(0)
  })

  test("shows the four fields, each with where the AI read it", async () => {
    await render()

    for (const title of [
      "What your page is about",
      "How you write",
      "Address, opening hours, phone",
      "What customers ask",
    ]) {
      expect(text()).toContain(title)
    }
    expect(text()).toContain("AI read from: page information and past posts")
    expect(text()).toContain("AI read from: comments on your posts")
    expect(text()).toContain("Do you ship? · Price?")
    expect(text()).toContain("[ADDRESS] · [HOURS]")
  })

  test("the first three fields have Edit and the fourth has none", async () => {
    await render()

    expect(buttons("Edit")).toHaveLength(3)
  })

  test("shows the notes told to the AI and the footer with the re-read button", async () => {
    await render()

    expect(text()).toContain("You told the AI")
    expect(text()).toContain("No emoji")
    expect(text()).toContain("Always give the address")
    expect(text()).toContain("Add a note")
    expect(text()).toContain("Updated")
    expect(buttons("Read the page again")).toHaveLength(1)
  })

  test("a thin page says so and asks what the seller sells, without the field cards", async () => {
    h.profile.mockResolvedValue(
      profile({ sells: field(""), status: "thin", voice: field("") }),
    )

    await render()

    expect(text()).toContain("The page does not have enough data yet")
    expect(text()).toContain("What is your page about?")
    expect(buttons("Edit")).toHaveLength(0)

    await type(document.body.querySelector("#page-profile-sells"), "Shoes")
    await press(buttons("Save")[0])

    expect(h.update).toHaveBeenCalledWith({
      destinationId: "d1",
      fields: { sells: "Shoes" },
      workspaceId: W,
    })
  })

  test("a page still being read shows the skeleton only, with no footer", async () => {
    h.profile.mockResolvedValue(profile({ builtAt: null, status: "building" }))

    await render()

    expect(document.body.querySelector("[aria-busy=true]")).not.toBeNull()
    expect(text()).not.toContain("What your page is about")
    expect(buttons("Read the page again")).toHaveLength(0)
  })

  test("a page never read says so at once with a Read the page button; pressing it asks once", async () => {
    h.profile.mockResolvedValue(profile({ builtAt: null, status: "notRead" }))

    await render()

    expect(text()).toContain("AI hasn't read this page yet.")
    expect(document.body.querySelector("[aria-busy=true]")).toBeNull()
    expect(buttons("Read the page again")).toHaveLength(0)
    expect(h.rebuild).not.toHaveBeenCalled()

    await press(buttons("Read the page")[0])

    expect(h.rebuild).toHaveBeenCalledTimes(1)
    expect(h.rebuild).toHaveBeenCalledWith({
      destinationId: "d1",
      workspaceId: W,
    })
    expect(text()).not.toContain("AI hasn't read this page yet.")
  })

  test("a first read that failed says so and offers the re-read", async () => {
    h.profile.mockResolvedValue(profile({ builtAt: null, status: "failed" }))

    await render()

    expect(text()).toContain("AI could not read your page yet")
    expect(buttons("Read the page again")).toHaveLength(1)
  })

  test("a load error says so in plain words and offers a retry, with no field", async () => {
    h.profile.mockRejectedValue(new Error("boom"))

    await render()

    expect(text()).toContain("Failed to load data")
    expect(buttons("Try again")).toHaveLength(1)
    expect(text()).not.toContain("What your page is about")
  })

  test("a workspace with no destination says so and links to connecting one", async () => {
    h.destinations.mockResolvedValue({ items: [] })

    await render()

    expect(text()).toContain("No accounts connected")
    expect(h.profile).not.toHaveBeenCalled()
  })

  test("editing a field saves only that field and refreshes the profile and the status", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    await render()

    await press(buttons("Edit")[0])
    await type(document.body.querySelector("textarea"), "Pastries")
    await press(buttons("Save")[0])

    expect(h.update).toHaveBeenCalledWith({
      destinationId: "d1",
      fields: { sells: "Pastries" },
      workspaceId: W,
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["page-profile"] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["ai-status"] })
    expect(document.body.querySelector("textarea")).toBeNull()
  })

  test("emptying a field saves it empty, so an old address or phone can be removed", async () => {
    h.profile.mockResolvedValue(
      profile({ sells: { editedByUser: false, sources: [], value: "Cakes" } }),
    )
    await render()

    await press(buttons("Edit")[0])
    await type(document.body.querySelector("textarea"), "")
    await press(buttons("Save")[0])

    expect(h.update).toHaveBeenCalledWith({
      destinationId: "d1",
      fields: { sells: "" },
      workspaceId: W,
    })
  })

  test("a field the seller wrote says so instead of naming sources", async () => {
    h.profile.mockResolvedValue(
      profile({ sells: { editedByUser: true, sources: [], value: "Mine" } }),
    )

    await render()

    expect(text()).toContain("You wrote this")
  })

  test("a failed save shows a plain message and keeps the editor open with the text", async () => {
    h.update.mockRejectedValue(new Error("boom"))
    await render()

    await press(buttons("Edit")[0])
    await type(document.body.querySelector("textarea"), "Pastries")
    await press(buttons("Save")[0])

    expect(document.body.querySelector("[role=alert]")).not.toBeNull()
    expect(document.body.querySelector("textarea")?.value).toBe("Pastries")
  })

  test("removing a note asks nothing, saves the rest and offers Undo that puts it back in its place", async () => {
    await render()
    // The server answers with the list as saved, and the profile is read again.
    h.profile.mockResolvedValue(
      profile({ instructions: ["Always give the address"] }),
    )

    await press(
      document.body.querySelector<HTMLElement>(
        "button[aria-label='Remove: No emoji']",
      ) ?? undefined,
    )

    expect(h.update).toHaveBeenCalledWith({
      destinationId: "d1",
      instructions: ["Always give the address"],
      workspaceId: W,
    })
    const [message, options] = h.toast.mock.calls[0]
    expect(message).toBe("Note removed")

    await act(() => options.action.onClick())
    await flush()

    expect(h.update).toHaveBeenLastCalledWith({
      destinationId: "d1",
      instructions: ["No emoji", "Always give the address"],
      workspaceId: W,
    })
  })

  test("Undo puts back only the removed note, keeping a note added since", async () => {
    await render()

    await press(
      document.body.querySelector<HTMLElement>(
        "button[aria-label='Remove: No emoji']",
      ) ?? undefined,
    )
    const [, options] = h.toast.mock.calls[0]
    // Meanwhile the list changed: the removal landed and a note was added.
    h.profile.mockResolvedValue(
      profile({ instructions: ["Always give the address", "Short posts"] }),
    )
    await act(() => queryClient.invalidateQueries())
    await flush()

    await act(() => options.action.onClick())
    await flush()

    expect(h.update).toHaveBeenLastCalledWith({
      destinationId: "d1",
      instructions: ["No emoji", "Always give the address", "Short posts"],
      workspaceId: W,
    })
  })

  test("switching destination closes an open editor, so page A's draft is never saved into page B", async () => {
    h.destinations.mockResolvedValue({
      items: [
        {
          destinations: [
            { id: "d1", name: "Cafe", provider: "facebook" },
            { id: "d2", name: "Shop", provider: "facebook" },
          ],
          provider: "facebook",
        },
      ],
    })
    await render({ destinationId: "d1" })
    await press(buttons("Edit")[0])
    await type(document.body.querySelector("textarea"), "Pastries")

    await render({ destinationId: "d2" })

    expect(document.body.querySelector("textarea")).toBeNull()
    expect(h.update).not.toHaveBeenCalled()
  })

  test("a link to a page that is gone shows the first page and keeps the page switcher", async () => {
    h.destinations.mockResolvedValue({
      items: [
        {
          destinations: [
            { id: "d1", name: "Cafe", provider: "facebook" },
            { id: "d2", name: "Shop", provider: "facebook" },
          ],
          provider: "facebook",
        },
      ],
    })

    await render({ destinationId: "gone" })

    expect(h.profile).toHaveBeenLastCalledWith(
      expect.objectContaining({ destinationId: "d1" }),
    )
    expect(
      document.body.querySelector(
        `[aria-label="${messages.socialPostsAi.pageProfile.pickPage}"]`,
      ),
    ).not.toBeNull()
  })

  test("adding a note sends the whole list", async () => {
    await render()

    await press(buttons("Add a note")[0])
    await type(
      document.body.querySelector("input[aria-label='Add a note']"),
      "Use metric units",
    )
    await press(buttons("Save")[0])

    expect(h.update).toHaveBeenCalledWith({
      destinationId: "d1",
      instructions: ["No emoji", "Always give the address", "Use metric units"],
      workspaceId: W,
    })
  })

  test("at 20 notes there is no way to add another", async () => {
    h.profile.mockResolvedValue(
      profile({
        instructions: Array.from({ length: 20 }, (_, index) => `note ${index}`),
      }),
    )

    await render()

    expect(buttons("Add a note")).toHaveLength(0)
  })

  test("Read the page again asks once, waits for the worker's event and never polls", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 20 * 60_000) }),
    )
    await render()
    h.profile.mockClear()

    await press(buttons("Read the page again")[0])

    expect(h.rebuild).toHaveBeenCalledTimes(1)
    expect(h.rebuild).toHaveBeenCalledWith({
      destinationId: "d1",
      workspaceId: W,
    })
    const waiting = buttons("Reading the page…")[0] as HTMLButtonElement
    expect(waiting.disabled).toBe(true)

    // The press itself refreshes the profile once (the mutation invalidates
    // it); a minute of waiting adds no read.
    const readsAfterPress = h.profile.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(h.profile).toHaveBeenCalledTimes(readsAfterPress)

    await act(() => {
      h.handlers.pageProfileChanged?.({
        data: { destinationId: "d1", status: "ready" },
      })
    })
    await flush()

    expect(h.profile).toHaveBeenCalledTimes(readsAfterPress + 1)
    expect(buttons("Reading the page…")).toHaveLength(0)
    vi.useRealTimers()
  })

  test("a refresh that ended without a profile says so and frees the button", async () => {
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 20 * 60_000) }),
    )
    await render()
    await press(buttons("Read the page again")[0])

    await act(() => {
      h.handlers.pageProfileChanged?.({
        data: { destinationId: "d1", status: "failed" },
      })
    })
    await flush()

    expect(text()).toContain("AI could not read your page just now")
    expect(buttons("Read the page again")).toHaveLength(1)
  })

  test("an event about another destination changes nothing", async () => {
    await render()
    h.profile.mockClear()

    await act(() => {
      h.handlers.pageProfileChanged?.({
        data: { destinationId: "other", status: "ready" },
      })
    })

    expect(h.profile).not.toHaveBeenCalled()
  })

  test("the button is disabled with the reason for 10 minutes after the last read", async () => {
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 2 * 60_000) }),
    )

    await render()

    const button = buttons("Read the page again")[0] as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(text()).toContain("You can read the page again 10 minutes after")
  })

  test("switching destination while a re-read is awaited drops the waiting state", async () => {
    h.destinations.mockResolvedValue({
      items: [
        {
          destinations: [
            { id: "d1", name: "Cafe", provider: "facebook" },
            { id: "d2", name: "Shop", provider: "facebook" },
          ],
          provider: "facebook",
        },
      ],
    })
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 20 * 60_000) }),
    )
    await render({ destinationId: "d1" })
    await press(buttons("Read the page again")[0])
    expect(buttons("Reading the page…")).toHaveLength(1)

    await render({ destinationId: "d2" })

    expect(buttons("Reading the page…")).toHaveLength(0)
    expect(buttons("Read the page again")).toHaveLength(1)
  })

  test("a builtAt that arrives after its cooldown window never leaves the button disabled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 2 * 60_000) }),
    )
    await render()
    expect(
      (buttons("Read the page again")[0] as HTMLButtonElement).disabled,
    ).toBe(true)

    await act(() => vi.advanceTimersByTimeAsync(9 * 60_000))

    expect(
      (buttons("Read the page again")[0] as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(text()).not.toContain("You can read the page again")
    vi.useRealTimers()
  })

  test("a profile that already finished its cooldown when it arrives is enabled at once", async () => {
    h.profile.mockResolvedValue(
      profile({ builtAt: new Date(Date.now() - 60 * 60_000) }),
    )

    await render()

    expect(
      (buttons("Read the page again")[0] as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  test("a read that takes too long says so, stops the spinner, and a late event still refreshes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    h.profile.mockResolvedValue(profile({ builtAt: null, status: "building" }))
    await render()
    expect(document.body.querySelector("div[aria-busy=true]")).not.toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000 + 1000))

    expect(text()).toContain("This is taking longer than usual")
    expect(document.body.querySelector("div[aria-busy=true]")).toBeNull()

    h.profile.mockResolvedValue(profile())
    await act(() => {
      h.handlers.pageProfileChanged?.({
        data: { destinationId: "d1", status: "ready" },
      })
    })
    await flush()

    expect(text()).toContain("What your page is about")
    expect(text()).not.toContain("This is taking longer than usual")
    vi.useRealTimers()
  })

  test("a seller's edit before the first read shows the edited field with a reading footer, not the skeleton", async () => {
    h.profile.mockResolvedValue(
      profile({
        builtAt: null,
        sells: { editedByUser: true, sources: [], value: "Shoes" },
        status: "building",
        voice: field(""),
      }),
    )

    await render()

    expect(text()).toContain("Shoes")
    expect(text()).not.toContain("Nothing found yet")
    expect(document.body.querySelector("div[aria-busy=true]")).toBeNull()
    const reading = buttons("Reading the page…")[0] as HTMLButtonElement
    expect(reading.disabled).toBe(true)
  })

  test("the page has one main landmark at most", async () => {
    await render()

    expect(document.body.querySelectorAll("main")).toHaveLength(0)
  })

  test("a destination without a name shows the channel's name, not its id", async () => {
    h.destinations.mockResolvedValue({
      items: [
        {
          destinations: [
            { id: "d1", name: null, provider: "facebook" },
            { id: "d2", name: null, provider: "instagram" },
          ],
          provider: "facebook",
        },
      ],
    })

    await render()

    expect(text()).toContain("Facebook")
    expect(text()).not.toContain("facebook")
  })

  test("in a read-only workspace nothing can be changed", async () => {
    await render({ readOnly: true })

    for (const label of ["Edit", "Read the page again"]) {
      for (const button of buttons(label)) {
        expect((button as HTMLButtonElement).disabled).toBe(true)
      }
    }
    expect(buttons("Add a note")).toHaveLength(0)
  })
})
