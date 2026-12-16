// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({
  remove: vi.fn(),
  save: vi.fn(),
  toastSuccess: vi.fn(),
}))

const mutation = (run: (input: unknown) => unknown) => ({
  mutationOptions: (options: Record<string, unknown>) => ({
    ...options,
    mutationFn: (input: unknown) => run(input),
  }),
})

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    socialPostsAiAPIs: {
      privateDeleteOccasionAPI: mutation((input) => h.remove(input)),
      privateListOccasionsAPI: {
        key: () => ["occasions"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => ({
            ownDates: [
              {
                day: 14,
                id: "o1",
                month: 2,
                name: "Shop birthday",
                repeatsYearly: true,
                year: null,
              },
            ],
          }),
          queryKey: ["occasions", input],
        }),
      },
      privateSaveOccasionAPI: mutation((input) => h.save(input)),
    },
  },
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: h.toastSuccess }),
}))

const { OwnDatesSheet } = await import(
  "../src/features/social-posts-ai/components/own-dates-sheet"
)

let container: HTMLDivElement
let root: Root

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const buttons = (text: string) =>
  Array.from(document.body.querySelectorAll("button")).filter(
    (element) => element.textContent?.trim() === text,
  )
const press = async (element: HTMLElement | undefined) => {
  await act(() => element?.click())
  await flush()
}

beforeEach(async () => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.remove.mockResolvedValue({ id: "o1" })
  await act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <OwnDatesSheet onOpenChange={vi.fn()} open workspaceId="ws-1" />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("deleting an own date", () => {
  test("Delete asks first and deletes nothing until confirmed", async () => {
    await press(buttons("Delete")[0])

    expect(h.remove).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("Delete this date?")
    expect(document.body.textContent).toContain("Shop birthday")
  })

  test("confirming deletes that date once, with no Undo that would add it again", async () => {
    await press(buttons("Delete")[0])
    await press(buttons("Delete").at(-1))

    expect(h.remove).toHaveBeenCalledExactlyOnceWith({
      id: "o1",
      workspaceId: "ws-1",
    })
    expect(h.toastSuccess).toHaveBeenCalledWith("Deleted")
    expect(h.save).not.toHaveBeenCalled()
  })
})
