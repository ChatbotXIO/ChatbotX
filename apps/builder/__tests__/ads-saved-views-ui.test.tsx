// @vitest-environment jsdom

import type { SavedView } from "@chatbotx.io/business/ads-saved-view/schema"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { AdsSavedViewDialog } from "@/features/ads/components/ads-saved-view-dialog"
import { AdsSavedViewsManageDialog } from "@/features/ads/components/ads-saved-views-manage-dialog"
import {
  type AdsSavedViews,
  useAdsSavedViews,
} from "@/features/ads/hooks/use-ads-saved-views"

// The saved-view list after a change, and the manage dialog's states: the
// list is read again even when the tab was left before the answer, a shared
// view the member may not change shows no buttons, a delete is confirmed, and
// a failed read says so with a retry.
const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    adsAPI: {
      listSavedViews: {
        key: () => ["adsAPI", "listSavedViews"],
        infiniteOptions: () => ({
          queryKey: ["adsAPI", "listSavedViews", "list"],
          queryFn: () =>
            Promise.resolve({ data: [], total: 0, page: 1, perPage: 50 }),
          initialPageParam: 1,
          getNextPageParam: () => undefined,
        }),
      },
      saveView: {
        mutationOptions: (options: object) => ({
          mutationFn: mocks.save,
          ...options,
        }),
      },
      deleteSavedView: {
        mutationOptions: (options: object) => ({
          mutationFn: mocks.remove,
          ...options,
        }),
      },
    },
  },
}))

const view = (over: Partial<SavedView> = {}): SavedView => ({
  id: "1",
  name: "Paused on Meta",
  visibility: "personal",
  config: { level: "campaign", sort: "name", direction: "asc" },
  ignored: [],
  canEdit: true,
  updatedAt: "2026-12-26T10:00:00.000Z",
  ...over,
})

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
})

describe("the list after a change", () => {
  const Caller = ({ run }: { run: (views: AdsSavedViews) => void }) => {
    const savedViews = useAdsSavedViews("w1")
    useEffect(() => {
      run(savedViews)
    }, [savedViews, run])
    return null
  }

  test("a saved view is read again even when the tab was left before the answer", async () => {
    let answer: (value: unknown) => void = () => undefined
    mocks.save.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Caller
            run={(views) =>
              views.save(
                {
                  name: "A",
                  visibility: "personal",
                  config: { level: "campaign", sort: "name", direction: "asc" },
                },
                "ads.campaigns.views.saved",
              )
            }
          />
        </QueryClientProvider>,
      )
    })
    await flush()
    act(() => root.unmount())
    root = createRoot(container)

    await act(async () => {
      answer({})
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["adsAPI", "listSavedViews"],
    })
  })

  test("a refused change says why and reads the list again", async () => {
    mocks.remove.mockRejectedValue(new Error("boom"))
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Caller run={(views) => views.remove("1")} />
        </QueryClientProvider>,
      )
    })
    await flush()

    expect(mocks.toastError).toHaveBeenCalledWith(
      "ads.campaigns.views.errors.generic",
    )
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ["adsAPI", "listSavedViews"],
    })
  })
})

describe("the manage dialog", () => {
  const savedViews = (
    over: { views?: SavedView[]; isError?: boolean; isSuccess?: boolean } = {},
  ) => {
    const query = {
      isError: over.isError ?? false,
      isFetchNextPageError: false,
      isSuccess: over.isSuccess ?? true,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    }
    const state = {
      views: over.views ?? [view()],
      total: (over.views ?? [view()]).length,
      query,
      isSaving: false,
      isDeleting: false,
      save: vi.fn(),
      remove: vi.fn(),
    }
    return state as unknown as AdsSavedViews & {
      save: ReturnType<typeof vi.fn>
      remove: ReturnType<typeof vi.fn>
      query: typeof query
    }
  }
  const currentView = {
    level: "ad",
    sort: "status",
    direction: "desc",
  } as const
  const render = (views: ReturnType<typeof savedViews>, onClose = vi.fn()) => {
    act(() => {
      root.render(
        <AdsSavedViewsManageDialog
          canManage
          currentView={currentView}
          onClose={onClose}
          savedViews={views}
        />,
      )
    })
    return onClose
  }
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    )

  test("a shared view the member may not change has no buttons, only the reason", () => {
    render(
      savedViews({
        views: [view({ visibility: "shared", canEdit: false })],
      }),
    )

    expect(document.body.textContent).toContain(
      "ads.campaigns.views.manage.readOnly",
    )
    expect(button("actions.delete")).toBeUndefined()
    expect(button("ads.campaigns.views.manage.rename")).toBeUndefined()
  })

  test("use current settings replaces the config and refuses to overwrite a newer one", () => {
    const views = savedViews()
    render(views)

    act(() => button("ads.campaigns.views.manage.update")?.click())

    expect(views.save).toHaveBeenCalledWith(
      {
        id: "1",
        config: currentView,
        expectedUpdatedAt: "2026-12-26T10:00:00.000Z",
      },
      "ads.campaigns.views.updated",
    )
  })

  test("a delete is confirmed first", () => {
    const views = savedViews()
    render(views)

    act(() => button("actions.delete")?.click())
    expect(views.remove).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull()

    const confirm = Array.from(
      document.body.querySelectorAll('[role="alertdialog"] button'),
    ).find((candidate) => candidate.textContent?.trim() === "actions.delete")
    act(() => (confirm as HTMLButtonElement).click())

    expect(views.remove).toHaveBeenCalledWith("1", expect.any(Function))
  })

  test("a failed read says so with a retry, and keeps the rows it has", () => {
    const views = savedViews({ isError: true })
    render(views)

    expect(document.body.textContent).toContain("Paused on Meta")
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain("ads.campaigns.views.loadError")
    act(() => button("ads.time.error.retry")?.click())
    expect(views.query.refetch).toHaveBeenCalled()
  })

  test("it closes when no view is left, never an empty list", () => {
    const onClose = render(savedViews({ views: [] }))

    expect(onClose).toHaveBeenCalled()
  })
})

describe("renaming a view", () => {
  test("after a refused change the retry guards against the list's current revision, not the one the dialog opened with", () => {
    const opened = view({ updatedAt: "2026-12-26T10:00:00.000Z" })
    const savedViews = {
      views: [view({ updatedAt: "2026-12-26T11:00:00.000Z" })],
      isSaving: false,
      save: vi.fn(),
    } as unknown as AdsSavedViews
    act(() => {
      root.render(
        <AdsSavedViewDialog
          canManage
          mode={{ kind: "edit", view: opened }}
          onClose={vi.fn()}
          savedViews={savedViews}
        />,
      )
    })

    const input = document.body.querySelector("input") as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "Renamed")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const submit = document.body.querySelector(
      'button[type="submit"]',
    ) as HTMLButtonElement
    act(() => submit.click())

    expect(savedViews.save).toHaveBeenCalledWith(
      {
        id: "1",
        name: "Renamed",
        expectedUpdatedAt: "2026-12-26T11:00:00.000Z",
      },
      "ads.campaigns.views.renamed",
      expect.any(Function),
    )
  })
})
