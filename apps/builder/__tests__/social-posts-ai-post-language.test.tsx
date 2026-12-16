// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ profile: vi.fn() }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateGetPageProfileAPI: {
        key: () => ["profile"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.profile(input),
          queryKey: ["profile", input],
        }),
      },
    },
  },
}))

const { PostLanguageChips } = await import(
  "../src/features/social-posts-ai/components/post-language-chips"
)

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

const render = async (value: string | null = null, destinationId = "fb") => {
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <PostLanguageChips
            destinationId={destinationId}
            onChange={onChange}
            value={value}
            workspaceId="ws-1"
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const chips = () =>
  Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]
const chip = (text: string) =>
  chips().find((button) => button.textContent === text)

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.profile.mockResolvedValue({
    language: "Vietnamese",
    languages: ["Vietnamese", "English", "Thai", "Klingon"],
  })
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("PostLanguageChips", () => {
  test("offers the page's language, the profile's other languages, then Other", async () => {
    await render()

    expect(chips().map((button) => button.textContent)).toEqual([
      "Page language (Vietnamese)",
      "English",
      "Thai",
      "Other…",
    ])
  })

  test("the page's language is the one pressed until another is chosen", async () => {
    await render()

    expect(
      chip("Page language (Vietnamese)")?.getAttribute("aria-pressed"),
    ).toBe("true")
    expect(chip("English")?.getAttribute("aria-pressed")).toBe("false")
  })

  test("pressing a language reports its code, and the page chip reports none", async () => {
    await render("th")

    expect(chip("Thai")?.getAttribute("aria-pressed")).toBe("true")
    await act(() => chip("English")?.click())
    await act(() => chip("Page language (Vietnamese)")?.click())

    expect(onChange.mock.calls).toEqual([["en"], [null]])
  })

  test("a language picked under Other shows as its own pressed chip", async () => {
    await render("ja")

    expect(chip("Japanese")?.getAttribute("aria-pressed")).toBe("true")
  })

  test("with no known page language the first chip is just 'Page language'", async () => {
    h.profile.mockResolvedValue({ language: null, languages: [] })

    await render()

    expect(chips().map((button) => button.textContent)).toEqual([
      "Page language",
      "Other…",
    ])
  })
})
