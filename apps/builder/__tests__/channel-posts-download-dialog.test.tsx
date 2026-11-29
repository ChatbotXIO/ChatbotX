// @vitest-environment jsdom

import {
  CHANNEL_POST_EXPORT_COLUMNS,
  MAX_EXPORT_TAG_FILTERS,
} from "@chatbotx.io/business/channel-post/export-columns"
import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import messages from "../messages/en.json"
import type { ManagedPost } from "../src/features/channel-posts/components/post-row"
import type { PostsExportKind } from "../src/features/channel-posts/lib/posts-list-input"

type StubProps = {
  defaultValue?: string[]
  onValueChange: (value: string[]) => void
  options: { disabled?: boolean; label: string; value: string }[]
  placeholder?: string
}

const mocks = vi.hoisted(() => ({
  downloadPostsExport: vi.fn(),
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
  tagInput: undefined as
    | undefined
    | ((page: number) => Record<string, unknown>),
  tags: {
    data: [] as { id: string; name: string }[] | undefined,
    hasNextPage: false,
    isError: false,
    isPending: false,
    isSuccess: true,
  },
  toast: { error: vi.fn(), warning: vi.fn() },
}))

vi.mock("sonner", () => ({ toast: mocks.toast }))
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useInfiniteQuery: (options: {
    input: (page: number) => Record<string, unknown>
  }) => {
    mocks.tagInput = options.input
    return {
      data: mocks.tags.data
        ? { pages: [{ data: mocks.tags.data, pageCount: 1 }] }
        : undefined,
      fetchNextPage: mocks.fetchNextPage,
      hasNextPage: mocks.tags.hasNextPage,
      isError: mocks.tags.isError,
      isFetchingNextPage: false,
      isPending: mocks.tags.isPending,
      isSuccess: mocks.tags.isSuccess,
      refetch: mocks.refetch,
    }
  },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    tagsAPI: {
      privateListWorkspaceTagOptionsAPI: {
        infiniteOptions: (options: unknown) => options,
      },
    },
  },
}))
vi.mock("@/features/channel-posts/lib/download-export", () => ({
  EXPORT_FAILURE_MESSAGE_KEYS: {
    failed: "posts.export.failed",
    quotaExceeded: "posts.export.quotaExceeded",
    workspaceBlocked: "posts.export.blocked",
  },
  downloadPostsExport: mocks.downloadPostsExport,
}))

// A plain list stands in for the popover: the test is about which options the
// dialog offers and what a pick sends, not about the popup behaviour.
vi.mock("@chatbotx.io/ui/components/ui/sersavan/multi-select", async () => {
  const React = await import("react")
  return {
    MultiSelect: ({
      defaultValue = [],
      onValueChange,
      options,
      placeholder,
    }: StubProps) => {
      const [selected, setSelected] = React.useState<string[]>(defaultValue)
      return (
        <div
          data-multiselect={placeholder}
          data-selected={JSON.stringify(selected)}
        >
          {options.map((option) => (
            <button
              aria-pressed={selected.includes(option.value)}
              data-option={option.value}
              disabled={option.disabled}
              key={option.value}
              onClick={() => {
                const next = selected.includes(option.value)
                  ? selected.filter((value) => value !== option.value)
                  : [...selected, option.value]
                setSelected(next)
                onValueChange(next)
              }}
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
      )
    },
  }
})

const { PostDownloadDialog } = await import(
  "../src/features/channel-posts/components/post-download-dialog"
)
const { buildExportOptions, exportColumnCatalog } = await import(
  "../src/features/channel-posts/lib/export-dialog-options"
)

const post = (channel: string) =>
  ({ caption: "Post", channel, id: "p1" }) as unknown as ManagedPost

type RenderOptions = {
  canViewContactData?: boolean
  channel?: string
  isBusy?: boolean
  kind: PostsExportKind
  readOnly?: boolean
}

let root: Root
let container: HTMLDivElement
const startChannelExport = vi.fn()
const onOpenChange = vi.fn()

const render = ({
  canViewContactData = true,
  channel = "messenger",
  isBusy = false,
  kind,
  readOnly = false,
}: RenderOptions) =>
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <PostDownloadDialog
          canViewContactData={canViewContactData}
          channelExport={{ isBusy, start: startChannelExport }}
          kind={kind}
          onOpenChange={onOpenChange}
          open
          post={post(channel)}
          readOnly={readOnly}
          workspaceId="ws-1"
        />
      </NextIntlClientProvider>,
    )
  })

const body = document.body
const columnPicker = () =>
  body.querySelector<HTMLElement>('[data-multiselect="Select columns"]')
const tagSearch = () =>
  body.querySelector<HTMLInputElement>('input[type="search"]')
const tagButton = (name: string) =>
  Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === name,
  )
const toggleTag = (name: string) => click(tagButton(name))
const typeInTagSearch = (value: string) =>
  act(() => {
    const input = tagSearch() as HTMLInputElement
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const optionValues = (picker: HTMLElement | null) =>
  Array.from(picker?.querySelectorAll<HTMLElement>("[data-option]") ?? []).map(
    (node) => node.dataset.option,
  )
const selectedValues = (picker: HTMLElement | null): string[] =>
  JSON.parse(picker?.dataset.selected ?? "[]")
const click = (element: Element | null | undefined) =>
  act(() => (element as HTMLElement).click())
const toggleOption = (picker: HTMLElement | null, value: string) =>
  click(picker?.querySelector(`[data-option="${value}"]`))
const submitButton = () =>
  Array.from(body.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.includes("Download CSV"),
  ) as HTMLButtonElement
const dedupeSwitch = () => body.querySelector<HTMLElement>('[role="switch"]')
const sourceRadio = (value: string) =>
  body.querySelector<HTMLElement>(`input[type="radio"][value="${value}"]`)
const submit = async () => {
  await act(() => {
    submitButton().click()
    return Promise.resolve()
  })
}
const downloadedUrl = (): URL =>
  new URL(
    mocks.downloadPostsExport.mock.calls.at(-1)?.[0] as string,
    "http://localhost",
  )

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // jsdom has no PointerEvent, which the switch's click handler constructs.
  window.PointerEvent ??= MouseEvent as unknown as typeof PointerEvent
  vi.clearAllMocks()
  mocks.tags.data = [
    { id: "t1", name: "VIP" },
    { id: "t2", name: "Lead" },
  ]
  mocks.tags.hasNextPage = false
  mocks.tags.isError = false
  mocks.tags.isPending = false
  mocks.tags.isSuccess = true
  mocks.downloadPostsExport.mockResolvedValue({
    status: "saved",
    truncated: false,
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("PostDownloadDialog", () => {
  test.each([
    ["comments", ["createdAt", "post", "customer", "phone", "text", "hidden"]],
    ["phones", ["phone"]],
    ["emails", ["customer", "email", "firstCommentAt", "post"]],
  ] as const)("preselects the default columns of %s", (kind, expected) => {
    render({ kind })

    expect(selectedValues(columnPicker())).toEqual(expected)
  })

  test("a stored read offers the stored-only columns, the tag picker and no source switch on a channel that cannot be read", () => {
    render({ channel: "whatsapp", kind: "comments" })

    expect(optionValues(columnPicker())).toEqual(
      exportColumnCatalog("comments").map((item) => item.column),
    )
    expect(tagSearch()).not.toBeNull()
    expect(body.querySelector('[role="radiogroup"]')).toBeNull()
  })

  test("reading from the channel hides the stored-only columns and the tag picker", () => {
    render({ kind: "comments" })

    click(sourceRadio("channel"))

    const offered = optionValues(columnPicker())
    for (const stored of ["tags", "conversationLink", "assignee"]) {
      expect(offered).not.toContain(stored)
    }
    expect(offered).toContain("phone")
    expect(tagSearch()).toBeNull()
  })

  test("columns hidden by the channel source come back when switching to stored, even after editing the picker", () => {
    render({ kind: "comments" })
    toggleOption(columnPicker(), "tags")
    click(sourceRadio("channel"))

    toggleOption(columnPicker(), "customer")
    click(sourceRadio("stored"))

    expect(selectedValues(columnPicker())).toEqual([
      "createdAt",
      "post",
      "phone",
      "text",
      "hidden",
      "tags",
    ])
  })

  test("without the contact-data permission the protected columns are hidden and not preselected", () => {
    render({ canViewContactData: false, kind: "comments" })

    const offered = optionValues(columnPicker())
    for (const protectedColumn of [
      "phone",
      "email",
      "conversationLink",
      "assignee",
    ]) {
      expect(offered).not.toContain(protectedColumn)
    }
    expect(selectedValues(columnPicker())).toEqual([
      "createdAt",
      "post",
      "customer",
      "text",
      "hidden",
    ])
  })

  test("a stored download requests the picked columns with translated headers", async () => {
    render({ kind: "phones" })

    await submit()

    const url = downloadedUrl()
    expect(url.pathname).toBe("/space/ws-1/posts/export")
    expect(url.searchParams.get("kind")).toBe("phones")
    expect(url.searchParams.getAll("postId")).toEqual(["p1"])
    expect(url.searchParams.getAll("columns")).toEqual(["phone"])
    expect(url.searchParams.get("headerStyle")).toBe("labels")
    expect(url.searchParams.get("locale")).toBe("en")
    expect(url.searchParams.get("dedupe")).toBe("byValue")
    expect(url.searchParams.has("tagIds")).toBe(false)
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("the dialog stays open when the download fails", async () => {
    mocks.downloadPostsExport.mockResolvedValue({ status: "failed" })
    render({ kind: "comments" })

    await submit()

    expect(mocks.toast.error).toHaveBeenCalledWith(
      "The export failed. Try again.",
    )
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  test("the tags picked filter a stored read", async () => {
    render({ kind: "comments" })

    toggleTag("VIP")
    toggleTag("Lead")
    await submit()

    expect(downloadedUrl().searchParams.getAll("tagIds")).toEqual(["t1", "t2"])
  })

  test("the tag picker stops at the server's limit and says so", async () => {
    mocks.tags.data = Array.from(
      { length: MAX_EXPORT_TAG_FILTERS + 2 },
      (_, i) => ({
        id: `t${i}`,
        name: `Tag ${i}`,
      }),
    )
    render({ kind: "comments" })
    expect(body.textContent).toContain(
      `Pick up to ${MAX_EXPORT_TAG_FILTERS} tags.`,
    )

    for (let i = 0; i < MAX_EXPORT_TAG_FILTERS; i++) {
      toggleTag(`Tag ${i}`)
    }
    expect(tagButton(`Tag ${MAX_EXPORT_TAG_FILTERS}`)?.disabled).toBe(true)
    // A picked tag can still be taken off at the cap.
    expect(tagButton("Tag 0")?.disabled).toBe(false)
    await submit()

    expect(downloadedUrl().searchParams.getAll("tagIds")).toHaveLength(
      MAX_EXPORT_TAG_FILTERS,
    )
  })

  test("the dedupe toggle is on for phones and emails, maps to byValue and none, and is absent for comments", async () => {
    render({ kind: "emails" })
    expect(dedupeSwitch()?.getAttribute("aria-checked")).toBe("true")

    click(dedupeSwitch())
    await submit()
    expect(downloadedUrl().searchParams.get("dedupe")).toBe("none")

    act(() => root.unmount())
    root = createRoot(container)
    render({ kind: "comments" })
    expect(dedupeSwitch()).toBeNull()
    await submit()
    expect(downloadedUrl().searchParams.has("dedupe")).toBe(false)
  })

  test("a channel read starts the export with the options and no tags", async () => {
    render({ kind: "phones" })
    toggleTag("VIP")

    click(sourceRadio("channel"))
    await submit()

    expect(mocks.downloadPostsExport).not.toHaveBeenCalled()
    expect(startChannelExport).toHaveBeenCalledExactlyOnceWith(
      "phones",
      ["p1"],
      {
        columns: ["phone"],
        dedupe: "byValue",
        headerStyle: "labels",
        locale: "en",
      },
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("the button is disabled when no column is selected", () => {
    render({ kind: "phones" })

    for (const value of selectedValues(columnPicker())) {
      toggleOption(columnPicker(), value as string)
    }

    expect(submitButton().disabled).toBe(true)
  })

  test("an expired workspace and a running channel export disable the button", () => {
    render({ kind: "comments", readOnly: true })
    expect(submitButton().disabled).toBe(true)

    act(() => root.unmount())
    root = createRoot(container)
    render({ isBusy: true, kind: "comments" })
    expect(submitButton().disabled).toBe(false)
    click(sourceRadio("channel"))
    expect(submitButton().disabled).toBe(true)
  })

  test("shows the loading, empty and error states of the tag picker", () => {
    mocks.tags.isPending = true
    mocks.tags.isSuccess = false
    mocks.tags.data = undefined
    render({ kind: "comments" })
    expect(body.textContent).toContain("Loading tags...")

    mocks.tags.isPending = false
    mocks.tags.isSuccess = true
    mocks.tags.data = []
    render({ kind: "comments" })
    expect(body.textContent).toContain("This workspace has no tags yet.")

    mocks.tags.isSuccess = false
    mocks.tags.isError = true
    render({ kind: "comments" })
    expect(body.textContent).toContain("Could not load tags.")
    click(
      Array.from(body.querySelectorAll("button")).find(
        (button) => button.textContent === "Retry",
      ),
    )
    expect(mocks.refetch).toHaveBeenCalledOnce()
  })

  test("searches tags on the server after a pause, one page at a time, ad labels included", () => {
    vi.useFakeTimers()
    try {
      mocks.tags.data = [{ id: "ad1", name: "ad_id.123" }]
      mocks.tags.hasNextPage = true
      render({ kind: "comments" })
      expect(tagButton("ad_id.123")).toBeDefined()
      expect(mocks.tagInput?.(1)).toEqual({
        name: undefined,
        page: 1,
        perPage: 50,
        workspaceId: "ws-1",
      })

      typeInTagSearch("vip")
      expect(mocks.tagInput?.(1).name).toBeUndefined()
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(mocks.tagInput?.(2)).toEqual({
        name: "vip",
        page: 2,
        perPage: 50,
        workspaceId: "ws-1",
      })

      click(
        Array.from(body.querySelectorAll("button")).find(
          (button) => button.textContent === "Load more",
        ),
      )
      expect(mocks.fetchNextPage).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  test("says when no tag matches the search", () => {
    vi.useFakeTimers()
    try {
      mocks.tags.data = []
      render({ kind: "comments" })
      typeInTagSearch("zzz")
      act(() => {
        vi.advanceTimersByTime(300)
      })
      expect(body.textContent).toContain("No tags match your search.")
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("export dialog options", () => {
  test("every column has a translated header", () => {
    for (const column of Object.keys(CHANNEL_POST_EXPORT_COLUMNS)) {
      expect(messages.posts.export.columns).toHaveProperty(column)
    }
  })

  test("a comment export sends no dedupe and a stored one keeps its tags", () => {
    expect(
      buildExportOptions({
        columns: ["post"],
        dedupe: true,
        kind: "comments",
        locale: "vi",
        source: "stored",
        tagIds: ["t1"],
      }),
    ).toEqual({
      columns: ["post"],
      headerStyle: "labels",
      locale: "vi",
      tagIds: ["t1"],
    })
  })
})
