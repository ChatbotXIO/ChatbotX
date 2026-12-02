// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  TagComboboxField,
  TagMultiSelectField,
} from "@/features/tags/components/tag-picker-field"

type TagRow = { id: string; name: string; color: null }

const { infiniteInputs, nameQueryInputs, state } = vi.hoisted(() => ({
  infiniteInputs: [] as unknown[],
  nameQueryInputs: [] as unknown[],
  state: {
    page: [] as TagRow[],
    names: [] as TagRow[],
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: (value: string) => value,
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    tagsAPI: {
      privateListWorkspaceTagOptionsAPI: {
        infiniteOptions: (options: { input: (page: number) => unknown }) => {
          infiniteInputs.push(options.input(1))
          return {}
        },
        queryOptions: (options: unknown) => {
          nameQueryInputs.push(options)
          return options
        },
      },
    },
  },
}))
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: undefined,
  useInfiniteQuery: () => ({
    data: { pages: [{ data: state.page, pageCount: 1 }] },
    hasNextPage: false,
    isError: false,
    isPending: false,
  }),
  useQueries: ({ queries }: { queries: unknown[] }) =>
    queries.map(() => ({ data: { data: state.names, pageCount: 1 } })),
}))

const noop = () => {
  // jsdom does not implement this API
}
class ResizeObserverStub {
  observe = noop
  unobserve = noop
  disconnect = noop
}
globalThis.ResizeObserver ??=
  ResizeObserverStub as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= noop

type Form = { tagId: string; tagIds: string[] }

let root: Root
let container: HTMLDivElement
let latest: Form

const Harness = ({ multi, tagId }: { multi?: boolean; tagId?: string }) => {
  const form = useForm<Form>({
    defaultValues: { tagId: tagId ?? "", tagIds: tagId ? [tagId] : [] },
  })
  latest = form.watch()
  return (
    <FormProvider {...form}>
      {multi ? (
        <TagMultiSelectField<Form> name="tagIds" />
      ) : (
        <TagComboboxField<Form> name="tagId" />
      )}
    </FormProvider>
  )
}

const render = (props: { multi?: boolean; tagId?: string } = {}) => {
  act(() => {
    root.render(<Harness {...props} />)
  })
}

const openPicker = () => {
  act(() => {
    container
      .querySelector("button[role='combobox']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

const items = () =>
  Array.from(document.querySelectorAll("[cmdk-item]")).map(
    (item) => item.textContent,
  )

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  state.page = []
  state.names = []
  infiniteInputs.length = 0
  nameQueryInputs.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.replaceChildren()
})

describe("TagComboboxField", () => {
  test("searches on the server with what was typed and does not filter the page again", () => {
    // The server's answer for "zzz" does not contain "zzz" in its name; a
    // client-side filter would hide it.
    state.page = [{ id: "7", name: "ad_id.5251", color: null }]
    render()
    openPicker()

    const input = document.querySelector("input") as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(input, "zzz")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

    expect(infiniteInputs.at(-1)).toMatchObject({
      name: "zzz",
      perPage: 50,
      workspaceId: "ws-1",
    })
    expect(items()).toEqual(["ad_id.5251"])
  })

  test("picking a tag stores its id", () => {
    state.page = [
      { id: "7", name: "alpha", color: null },
      { id: "8", name: "beta", color: null },
    ]
    render()
    openPicker()

    act(() => {
      document
        .querySelectorAll("[cmdk-item]")[1]
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(latest.tagId).toBe("8")
  })

  test("shows the name of the chosen tag even when it is not on the shown page", () => {
    state.page = [{ id: "7", name: "alpha", color: null }]
    state.names = [{ id: "99", name: "far-away-tag", color: null }]
    render({ tagId: "99" })

    expect(container.textContent).toContain("far-away-tag")
    expect(nameQueryInputs.at(-1)).toMatchObject({
      input: { ids: ["99"], workspaceId: "ws-1" },
    })
  })
})

describe("TagMultiSelectField", () => {
  test("keeps picked tags beyond the first page and shows their names", () => {
    state.page = [{ id: "7", name: "alpha", color: null }]
    state.names = [{ id: "99", name: "far-away-tag", color: null }]
    render({ multi: true, tagId: "99" })
    openPicker()

    act(() => {
      document
        .querySelector("[cmdk-item]")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(latest.tagIds).toEqual(["99", "7"])
    expect(container.textContent).toContain("far-away-tag")
  })

  test("looks the picked ids up in slices of one page", () => {
    const ids = Array.from({ length: 120 }, (_, index) => String(index + 1))
    function Many() {
      const form = useForm<Form>({ defaultValues: { tagId: "", tagIds: ids } })
      return (
        <FormProvider {...form}>
          <TagMultiSelectField<Form> name="tagIds" />
        </FormProvider>
      )
    }
    act(() => root.render(<Many />))

    // One lookup per slice; a re-render repeats the same three.
    expect(
      nameQueryInputs
        .slice(-3)
        .map(
          (query) => (query as { input: { ids: string[] } }).input.ids.length,
        ),
    ).toEqual([50, 50, 20])
  })
})
