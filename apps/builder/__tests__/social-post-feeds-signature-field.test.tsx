// @vitest-environment jsdom

import { QueryClientProvider } from "@tanstack/react-query"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { Feed } from "../src/features/social-post-feeds/lib/feed-draft"
import { makeQueryClient } from "./query-test-utils"

const h = vi.hoisted(() => ({ list: vi.fn() }))

vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    postSnippetsAPIs: {
      privateListPostSnippetsAPI: {
        key: () => ["snippets"],
        queryOptions: ({ input, ...rest }: { input: unknown }) => ({
          ...rest,
          queryFn: () => h.list(input),
          queryKey: ["snippets", input],
        }),
      },
    },
  },
}))

const { FeedSignatureField } = await import(
  "../src/features/social-post-feeds/components/feed-signature-field"
)
const { draftOfFeed, EMPTY_FEED_DRAFT } = await import(
  "../src/features/social-post-feeds/lib/feed-draft"
)

let container: HTMLDivElement
let root: Root

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const renderField = async (
  signatureId: string | null,
  onChange: (id: string | null) => void,
  isNewFeed = false,
) => {
  act(() => {
    root.render(
      <QueryClientProvider client={makeQueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages}>
          <FeedSignatureField
            isNewFeed={isNewFeed}
            onChange={onChange}
            signatureId={signatureId}
            workspaceId="w1"
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
  return container.querySelector("select") as HTMLSelectElement
}

const choose = (select: HTMLSelectElement, value: string) => {
  act(() => {
    select.value = value
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  h.list.mockResolvedValue({
    items: [
      {
        content: "— A",
        id: "7",
        isDefault: false,
        kind: "signature",
        name: "Shop A",
        position: 0,
      },
    ],
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("feed signature field", () => {
  test("lists only the workspace's signatures and saves the chosen id", async () => {
    const onChange = vi.fn()

    const select = await renderField(null, onChange)
    choose(select, "7")

    expect(h.list).toHaveBeenCalledWith({
      kind: "signature",
      workspaceId: "w1",
    })
    expect(Array.from(select.options, (option) => option.text)).toEqual([
      "No signature",
      "Shop A",
    ])
    expect(onChange).toHaveBeenCalledWith("7")
  })

  test("choosing none sends null", async () => {
    const onChange = vi.fn()

    const select = await renderField("7", onChange)
    choose(select, "")

    expect(onChange).toHaveBeenCalledWith(null)
  })

  test("a new feed starts on the workspace's default signature, once", async () => {
    h.list.mockResolvedValue({
      items: [
        {
          content: "— A",
          id: "7",
          isDefault: false,
          kind: "signature",
          name: "Shop A",
          position: 0,
        },
        {
          content: "— B",
          id: "8",
          isDefault: true,
          kind: "signature",
          name: "Shop B",
          position: 1,
        },
      ],
    })
    const onChange = vi.fn()

    await renderField(null, onChange, true)

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith("8")
  })

  test("an existing feed keeps its choice, even none", async () => {
    h.list.mockResolvedValue({
      items: [
        {
          content: "— B",
          id: "8",
          isDefault: true,
          kind: "signature",
          name: "Shop B",
          position: 0,
        },
      ],
    })
    const onChange = vi.fn()

    await renderField(null, onChange, false)

    expect(onChange).not.toHaveBeenCalled()
  })

  test("a feed's signature is kept in the form, an empty draft has none", () => {
    expect(EMPTY_FEED_DRAFT.signatureId).toBeNull()
    const feed = { signatureId: "7" } as Feed
    expect(draftOfFeed(feed).signatureId).toBe("7")
  })
})
