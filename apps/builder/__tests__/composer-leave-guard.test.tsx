// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  create: vi.fn(),
  finishInvalidate: null as null | (() => void),
  push: vi.fn(),
  replace: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateCreateSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.create(input),
        }),
      },
      privateUpdateSocialPostAiStudioAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: () => Promise.resolve({ aiStudio: null }),
        }),
      },
      privatePublishSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: () => ({ id: "p1" }),
        }),
      },
      privateUpdateSocialPostAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.update(input),
        }),
      },
    },
  },
}))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}))
vi.mock("../src/features/social-posts/lib/invalidate-social-post", () => ({
  // Slow, like the real refetch: the page re-renders before the redirect.
  invalidateSocialPost: () =>
    new Promise<void>((resolve) => {
      h.finishInvalidate = resolve
    }),
}))

const { useComposerSubmit } = await import(
  "../src/features/social-posts/hooks/use-composer-submit"
)
const { useSavedBaseline } = await import(
  "../src/features/social-posts/hooks/use-saved-baseline"
)
const { useLeaveGuard } = await import("../src/hooks/use-leave-guard")

let container: HTMLDivElement
let root: Root
let setText: (text: string) => void
let setAt: (at: number | undefined) => void
let save: ReturnType<typeof useComposerSubmit>["save"]

// What the composer does: its content and time are the compared value, a save
// makes the saved value the new baseline, and a leave goes through the guard.
const Probe = ({
  initialAt,
  isNew = false,
}: {
  initialAt?: number
  isNew?: boolean
}) => {
  const [text, setTextState] = useState("hello")
  const [at, setAtState] = useState<number | undefined>(initialAt)
  setText = setTextState
  setAt = setAtState
  const baseline = useSavedBaseline({ at, text })
  const guard = useLeaveGuard(baseline.isDirty)
  save = useComposerSubmit({
    aiFilled: false,
    language: null,
    content: { targets: [], text } as never,
    navigate: guard.navigate,
    onFilesSaved: baseline.markSaved,
    repeat: null,
    signatureId: null,
    socialPost: isNew
      ? undefined
      : ({ id: "9", status: "draft", targets: [] } as never),
    version: undefined,
    workspaceId: "w1",
  }).save
  return (
    <div>
      <a href="/space/w1/posts">list</a>
      {guard.dialog}
    </div>
  )
}

const mount = async (initialAt?: number, isNew = false) => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Probe initialAt={initialAt} isNew={isNew} />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
}

const clickList = () => {
  const swallow = (event: Event) => event.preventDefault()
  document.addEventListener("click", swallow)
  act(() => {
    container
      .querySelector("a")
      ?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }),
      )
  })
  document.removeEventListener("click", swallow)
}

const dialogOpen = () => document.body.textContent?.includes("Leave page?")

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.update.mockResolvedValue({ id: "9", status: "draft", targets: [] })
  h.create.mockResolvedValue({ id: "77", status: "draft", targets: [] })
  h.finishInvalidate = null
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("the composer's unsaved-edit signal", () => {
  test("an untouched composer does not ask before leaving", async () => {
    await mount()
    clickList()
    expect(dialogOpen()).toBe(false)
  })

  test("an edit asks before leaving", async () => {
    await mount()
    act(() => setText("changed"))
    clickList()
    expect(dialogOpen()).toBe(true)
  })

  test("after Save draft in edit mode, leaving asks nothing", async () => {
    await mount()
    act(() => setText("changed"))
    await act(async () => {
      save("draft")
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await act(async () => h.finishInvalidate?.())
    clickList()
    expect(dialogOpen()).toBe(false)
  })

  test("changing only the time counts as an edit", async () => {
    await mount(1000)
    act(() => setAt(2000))
    clickList()
    expect(dialogOpen()).toBe(true)
  })

  test("a time that came with the page (the calendar's ?at) is the starting value", async () => {
    await mount(1000)
    clickList()
    expect(dialogOpen()).toBe(false)
  })

  test("a save that redirects reaches its target and never calls back()", async () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined)
    await mount(undefined, true)
    act(() => setText("a new post"))
    await act(async () => {
      save("draft")
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    // The page is clean again while the refetch is still running.
    await act(() => Promise.resolve())
    expect(back).not.toHaveBeenCalled()
    await act(async () => h.finishInvalidate?.())
    expect(h.replace).toHaveBeenCalledWith("/space/w1/posts/77/edit")
    expect(h.push).not.toHaveBeenCalled()
  })
})
