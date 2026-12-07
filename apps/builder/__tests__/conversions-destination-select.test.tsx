// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  list: {
    value: {
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      data: { pages: [{ data: [] as unknown[] }] },
    },
  },
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  highlighted: undefined as string | undefined,
  lastInput: undefined as unknown,
  selected: { data: undefined as unknown },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: () => new Map(),
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionDestinations: (input: unknown) => {
    mocks.lastInput = input
    return {
      ...mocks.list.value,
      refetch: mocks.refetch,
      fetchNextPage: mocks.fetchNextPage,
    }
  },
  useConversionDestination: () => mocks.selected,
}))
vi.mock("@chatbotx.io/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ render }: { render: ReactNode }) => render,
  PopoverContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}))
vi.mock("@chatbotx.io/ui/components/ui/command", () => ({
  Command: ({ children, value }: { children: ReactNode; value?: string }) => (
    <div data-highlighted={value} data-testid="command">
      {children}
    </div>
  ),
  CommandInput: ({
    onValueChange,
  }: {
    onValueChange: (value: string) => void
  }) => (
    <input
      data-testid="search"
      onChange={(event) => onValueChange(event.target.value)}
    />
  ),
  CommandList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CommandEmpty: () => null,
  CommandGroup: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  CommandItem: ({
    children,
    onSelect,
    value,
  }: {
    children: ReactNode
    onSelect: () => void
    value: string
  }) => (
    <button data-testid={`item-${value}`} onClick={onSelect} type="button">
      {children}
    </button>
  ),
}))

const { DestinationSelect } = await import(
  "@/features/conversions/components/destination-select"
)

const destination = (
  key: string,
  name: string,
  connect: { status: "done" | "actionNeeded"; reasonCode: string | null },
) => ({
  destinationKey: key,
  name,
  platform: "meta",
  channel: "messenger",
  setup: {
    classification: "ready",
    stage: null,
    steps: [{ key: "connect", required: true, fixAction: null, ...connect }],
  },
})

describe("Send event destination picker", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.selected = { data: undefined }
    vi.clearAllMocks()
    mocks.list.value = {
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      data: {
        pages: [
          {
            data: [
              destination("meta:messenger:1", "Shop A", {
                status: "done",
                reasonCode: null,
              }),
            ],
          },
        ],
      },
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (onChange = vi.fn(), value: string | null = null) => {
    act(() => {
      root.render(
        <DestinationSelect labelId="label" onChange={onChange} value={value} />,
      )
    })
    return onChange
  }

  test("asks the server for the destinations that can send now, and lists them as a single choice", () => {
    const onChange = render()

    expect(mocks.lastInput).toMatchObject({ platform: "meta", connected: true })
    expect(container.textContent).toContain(
      "conversions.send.customer.destinationPlaceholder",
    )
    const items = container.querySelectorAll('[data-testid^="item-"]')
    // The text a reader gets: the decorative page picture is aria-hidden.
    const readText = (item: Element) => {
      const copy = item.cloneNode(true) as Element
      for (const hidden of Array.from(
        copy.querySelectorAll('[aria-hidden="true"]'),
      )) {
        hidden.remove()
      }
      return copy.textContent
    }
    expect(Array.from(items, readText)).toEqual([
      "conversions.kind.messenger · Shop A",
    ])
    act(() => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="item-meta:messenger:1"]',
        )
        ?.click()
    })
    expect(onChange).toHaveBeenCalledWith("meta:messenger:1")
  })

  test("the typed text is the server-side search, after a short pause", () => {
    vi.useFakeTimers()
    try {
      render()
      const input = container.querySelector<HTMLInputElement>(
        '[data-testid="search"]',
      )
      act(() => {
        if (input) {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )?.set?.call(input, " shop ")
          input.dispatchEvent(new Event("input", { bubbles: true }))
        }
      })
      expect(mocks.lastInput).not.toHaveProperty("search", "shop")
      act(() => {
        vi.advanceTimersByTime(400)
      })
      expect(mocks.lastInput).toMatchObject({ search: "shop" })
    } finally {
      vi.useRealTimers()
    }
  })

  test("a chosen destination outside the loaded page still shows its name", () => {
    mocks.selected = {
      data: destination("meta:messenger:9", "Far away", {
        status: "done",
        reasonCode: null,
      }),
    }
    render(vi.fn(), "meta:messenger:9")

    expect(container.querySelector("button")?.textContent).toContain(
      "conversions.kind.messenger · Far away",
    )
  })

  test("while the destinations load only a skeleton shows", () => {
    mocks.list.value = { ...mocks.list.value, isPending: true }
    render()

    expect(container.querySelector('[data-testid^="item-"]')).toBeNull()
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
  })

  test("a failed load shows an error with a retry, not an empty result", () => {
    mocks.list.value = { ...mocks.list.value, isError: true }
    render()

    expect(container.textContent).toContain("conversions.error.loadFailed")
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "actions.retry",
    )
    act(() => {
      retry?.click()
    })
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
  })

  test("more pages offer a Load more row that fetches the next page", () => {
    mocks.list.value = { ...mocks.list.value, hasNextPage: true }
    render()

    const more = container.querySelector<HTMLButtonElement>(
      '[data-testid="item-load-more"]',
    )
    expect(more?.textContent).toBe("actions.loadMore")
    act(() => {
      more?.click()
    })
    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1)
  })

  test("no further page, no Load more row", () => {
    render()

    expect(container.querySelector('[data-testid="item-load-more"]')).toBeNull()
  })

  test("the first result is highlighted so Enter chooses it, and again when the results change", () => {
    render()
    const highlighted = () =>
      container
        .querySelector('[data-testid="command"]')
        ?.getAttribute("data-highlighted")
    expect(highlighted()).toBe("meta:messenger:1")

    mocks.list.value = {
      ...mocks.list.value,
      data: {
        pages: [
          {
            data: [
              destination("meta:messenger:2", "Shop B", {
                status: "done",
                reasonCode: null,
              }),
            ],
          },
        ],
      },
    }
    render()
    expect(highlighted()).toBe("meta:messenger:2")
  })
})
