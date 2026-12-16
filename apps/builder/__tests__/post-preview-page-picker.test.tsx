// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type {
  ComposerPreviewItem,
  ComposerTarget,
} from "../src/features/social-posts/lib/composer-state"

// The dropdown renders each item as a button, so a test picks it by its label.
vi.mock("@chatbotx.io/ui/components/ui/select", async () => {
  const { createContext, useContext } = await import("react")
  type Pick = (value: string) => void
  const PickContext = createContext<Pick>(() => undefined)
  return {
    Select: ({
      children,
      onValueChange,
    }: {
      children: ReactNode
      onValueChange: Pick
    }) => (
      <PickContext.Provider value={onValueChange}>
        <div data-picker>{children}</div>
      </PickContext.Provider>
    ),
    SelectContent: ({ children }: { children: ReactNode }) => children,
    SelectItem: ({
      children,
      label,
      value,
    }: {
      children: ReactNode
      label?: string
      value: string
    }) => {
      const pick = useContext(PickContext)
      return (
        <button
          data-label={label}
          data-option={value}
          onClick={() => pick(value)}
          type="button"
        >
          {children}
        </button>
      )
    },
    SelectTrigger: () => null,
    SelectValue: () => null,
  }
})

const { PostPreview } = await import(
  "../src/features/social-posts/components/post-preview"
)

const item = (destinationId: string, text: string): ComposerPreviewItem => ({
  charactersUsed: text.length,
  contentType: "text",
  destinationId,
  issues: [],
  linkUrl: null,
  maxCharacters: null,
  mediaCount: 0,
  options: {},
  provider: "facebook",
  targetIndex: 0,
  text,
})

const destinations = new Map([
  [
    "1",
    {
      avatar: null,
      name: "Coffee House",
      provider: "facebook" as const,
      socialAccountId: null,
      viaFacebook: false,
    },
  ],
  [
    "2",
    {
      avatar: null,
      name: "Tea Corner",
      provider: "facebook" as const,
      socialAccountId: null,
      viaFacebook: false,
    },
  ],
])

describe("PostPreview page picker", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = async (
    items: ComposerPreviewItem[],
    targets: ComposerTarget[] = [],
  ) => {
    await act(() => {
      root.render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <PostPreview
            destinations={destinations}
            isLoading={false}
            items={items}
            media={[]}
            targets={targets}
          />
        </NextIntlClientProvider>,
      )
    })
  }

  const cardName = () =>
    container.querySelector("article header p")?.textContent ?? null

  test("one destination shows no picker; the card names the page", async () => {
    await render([item("1", "Hello")])

    expect(container.querySelector("[data-picker]")).toBeNull()
    expect(cardName()).toBe("Coffee House")
  })

  test("the thread parts, then the first comment, follow the post of their own destination", async () => {
    const target = (destinationId: string, changes: Partial<ComposerTarget>) =>
      ({
        destinationId,
        firstComment: "",
        media: null,
        parts: [],
        ...changes,
      }) as unknown as ComposerTarget

    await render(
      [item("1", "Hello")],
      [
        target("1", { firstComment: "Comment", parts: ["Part 2", " "] }),
        target("2", { firstComment: "Not this page" }),
      ],
    )

    expect(
      Array.from(container.querySelectorAll("ol li"), (li) => li.textContent),
    ).toEqual(["Part 2", "Comment"])
  })

  test("several destinations are one dropdown; picking one shows its post", async () => {
    await render([item("1", "Hello coffee"), item("2", "Hello tea")])

    const options = container.querySelectorAll("[data-option]")
    expect(options).toHaveLength(2)
    expect(options[0]?.textContent).toContain("Coffee House")
    expect(options[1]?.textContent).toContain("Tea Corner")
    // The name alone is what typing in the open list matches.
    expect(
      Array.from(options, (option) => option.getAttribute("data-label")),
    ).toEqual(["Coffee House", "Tea Corner"])
    expect(cardName()).toBe("Coffee House")

    await act(() => {
      ;(
        container.querySelector('[data-option="2"]') as HTMLButtonElement
      ).click()
    })

    expect(cardName()).toBe("Tea Corner")
    expect(container.querySelector("article")?.textContent).toContain(
      "Hello tea",
    )
  })
})
