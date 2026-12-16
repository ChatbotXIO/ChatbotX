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
  invalidate: vi.fn(),
  studio: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAPIs: {
      privateUpdateSocialPostAiStudioAPI: {
        mutationOptions: (options: Record<string, unknown>) => ({
          ...options,
          mutationFn: (input: unknown) => h.studio(input),
        }),
      },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { error: h.toastError } }))
vi.mock("@/features/social-posts/lib/invalidate-social-post", () => ({
  invalidateSocialPost: h.invalidate,
}))

const { usePostLanguage } = await import(
  "../src/features/social-posts-ai/hooks/use-post-language"
)

let container: HTMLDivElement
let root: Root
let current: ReturnType<typeof usePostLanguage>

const draft = {
  aiStudio: { language: "vi" },
  id: "p1",
  status: "draft",
} as never

const Probe = () => {
  current = usePostLanguage(draft, "ws-1")
  return null
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

beforeEach(async () => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <Probe />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("the post language of a saved draft", () => {
  test("is saved on the server when changed", async () => {
    h.studio.mockResolvedValue({ aiStudio: null })

    act(() => current.changeLanguage("ja"))
    await flush()

    expect(h.studio).toHaveBeenCalledWith({
      id: "p1",
      language: "ja",
      workspaceId: "ws-1",
    })
    expect(current.language).toBe("ja")
    expect(h.toastError).not.toHaveBeenCalled()
    // The cached post is refreshed, so the draft reopens in the saved language.
    expect(h.invalidate).toHaveBeenCalledWith(expect.anything(), "ws-1", "p1")
  })

  test("a failed save shows the language the server kept again and says why", async () => {
    h.studio.mockRejectedValue(
      new ORPCError("conflict", { message: "Could not save", status: 409 }),
    )

    act(() => current.changeLanguage("ja"))
    await flush()

    expect(current.language).toBe("vi")
    expect(h.toastError).toHaveBeenCalledWith("Could not save")
  })

  test("two overlapping failed saves end on the language the server confirmed, not the one shown in between", async () => {
    h.studio.mockRejectedValue(new Error("Could not save"))

    act(() => current.changeLanguage("ja"))
    act(() => current.changeLanguage("en"))
    await flush()
    await flush()

    expect(current.language).toBe("vi")
    expect(h.toastError).toHaveBeenCalledTimes(2)
  })

  test("a failed latest save goes back to the earlier pick the server accepted", async () => {
    h.studio
      .mockResolvedValueOnce({ aiStudio: { language: "ja" } })
      .mockRejectedValueOnce(new Error("Could not save"))

    act(() => current.changeLanguage("ja"))
    act(() => current.changeLanguage("en"))
    await flush()
    await flush()

    expect(h.studio.mock.calls.map(([input]) => input.language)).toEqual([
      "ja",
      "en",
    ])
    expect(current.language).toBe("ja")
  })
})
