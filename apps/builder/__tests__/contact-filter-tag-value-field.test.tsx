// @vitest-environment jsdom

import type { SelectOption } from "@chatbotx.io/ui/components/form/select-field"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type TagRow = { id: string; name: string; color: null }

const mocks = vi.hoisted(() => ({
  pages: { current: [] as TagRow[][] },
  hasNextPage: { current: false },
  isFetchingNextPage: { current: false },
  fetchNextPage: vi.fn(),
  formValue: { current: [] as string[] },
  lastProps: { current: undefined as Record<string, unknown> | undefined },
  inputs: [] as unknown[],
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}))
vi.mock("react-hook-form", () => ({
  useWatch: () => mocks.formValue.current,
}))
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: Symbol("keepPreviousData"),
  useInfiniteQuery: () => ({
    data: {
      pages: mocks.pages.current.map((data) => ({ data, pageCount: 2 })),
    },
    fetchNextPage: mocks.fetchNextPage,
    hasNextPage: mocks.hasNextPage.current,
    isError: false,
    isFetching: false,
    isFetchingNextPage: mocks.isFetchingNextPage.current,
    refetch: vi.fn(),
  }),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    tagsAPI: {
      privateListWorkspaceTagOptionsAPI: {
        infiniteOptions: (options: { input: (page: number) => unknown }) => {
          mocks.inputs.push(options.input(2))
          return {}
        },
      },
    },
  },
}))
vi.mock("@chatbotx.io/ui/components/form/multi-select-field", () => ({
  MultiSelectField: (props: Record<string, unknown>) => {
    mocks.lastProps.current = props
    return null
  },
}))

const { TagValueField } = await import(
  "../src/features/contact-filter/components/tag-value-field"
)

const tag = (id: string, name = `tag-${id}`): TagRow => ({
  id,
  name,
  color: null,
})

describe("contact filter TagValueField", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (props: Parameters<typeof TagValueField>[0] = {}) => {
    await act(() => {
      root.render(<TagValueField {...props} />)
    })
  }
  const shownValues = () =>
    (mocks.lastProps.current?.options as SelectOption[]).map((o) => o.value)

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.pages.current = []
    mocks.hasNextPage.current = false
    mocks.isFetchingNextPage.current = false
    mocks.fetchNextPage.mockReset()
    mocks.formValue.current = []
    mocks.lastProps.current = undefined
    mocks.inputs.length = 0
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  test("lists the tags of every loaded page, past the first 50", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) =>
      tag(String(index + 1)),
    )
    mocks.pages.current = [firstPage, [tag("51"), tag("52")]]

    await render()

    expect(shownValues()).toHaveLength(52)
    expect(shownValues()).toContain("51")
  })

  test("loads the next page when the list reaches its end", async () => {
    mocks.pages.current = [[tag("1")]]
    mocks.hasNextPage.current = true
    await render()

    const onReachEnd = mocks.lastProps.current?.onReachEnd as () => void
    onReachEnd()

    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1)
  })

  test("does not request a page while one is loading or none is left", async () => {
    mocks.pages.current = [[tag("1")]]
    mocks.hasNextPage.current = true
    mocks.isFetchingNextPage.current = true
    await render()
    ;(mocks.lastProps.current?.onReachEnd as () => void)()

    mocks.isFetchingNextPage.current = false
    mocks.hasNextPage.current = false
    await render()
    ;(mocks.lastProps.current?.onReachEnd as () => void)()

    expect(mocks.fetchNextPage).not.toHaveBeenCalled()
  })

  test("searches tags on the server and pages by workspace", async () => {
    await render()

    expect(mocks.lastProps.current?.serverSearch).toBe(true)
    expect(mocks.lastProps.current?.hideSelectAll).toBe(true)
    expect(mocks.inputs.at(-1)).toMatchObject({
      page: 2,
      perPage: 50,
      workspaceId: "ws-1",
    })
  })

  test("keeps a chosen tag after the search moves on", async () => {
    mocks.pages.current = [[tag("1", "VIP"), tag("2")]]
    await render()

    mocks.formValue.current = ["1"]
    mocks.pages.current = [[tag("3", "Lead")]]
    await render()

    expect(shownValues()).toEqual(["1", "3"])
  })

  test("names tags saved earlier from the looked-up labels", async () => {
    mocks.formValue.current = ["99"]
    mocks.pages.current = [[]]

    await render({ selectedOptions: [{ label: "Old tag", value: "99" }] })

    expect(mocks.lastProps.current?.options).toEqual([
      { label: "Old tag", value: "99" },
    ])
  })
})
