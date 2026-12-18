// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ avatarRequests: [] as string[][] }))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: (_workspaceId: string, inboxIds: readonly string[]) => {
    mocks.avatarRequests.push([...inboxIds])
    return new Map([["1", { inboxId: "1", avatar: "https://cdn.test/1.png" }]])
  },
}))

const { INBOX_PICKER_PAGE_SIZE, useInboxPicker } = await import(
  "../src/features/inboxes/hooks/use-inbox-picker"
)

type Picker = ReturnType<typeof useInboxPicker>

/** More inboxes than two pages: "Shop 1" … "Shop 60" on Messenger, "Outlet 61" … "Outlet 120" on WhatsApp. */
const INBOXES = Array.from({ length: 120 }, (_, i) => ({
  id: `${i + 1}`,
  name: i < 60 ? `Shop ${i + 1}` : `Outlet ${i + 1}`,
  channel: i < 60 ? "messenger" : "whatsapp",
}))

describe("useInboxPicker", () => {
  let container: HTMLDivElement
  let root: Root
  const picker: { current?: Picker } = {}

  function Harness({ chosenIds }: { chosenIds: string[] }) {
    picker.current = useInboxPicker({
      inboxes: INBOXES,
      chosenIds,
      unknownLabel: "gone",
    })
    return null
  }

  const render = (chosenIds: string[] = []) =>
    act(() => root.render(<Harness chosenIds={chosenIds} />))
  const shownIds = () => picker.current?.options.map((option) => option.value)

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.avatarRequests.length = 0
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("shows one page and the next one each time the list is scrolled to its end", () => {
    render()
    expect(picker.current?.serverSearch).toBe(true)
    expect(shownIds()).toEqual(
      INBOXES.slice(0, INBOX_PICKER_PAGE_SIZE).map((inbox) => inbox.id),
    )

    act(() => picker.current?.onReachEnd())
    expect(shownIds()).toHaveLength(
      Math.min(2 * INBOX_PICKER_PAGE_SIZE, INBOXES.length),
    )
    // Scrolling on until every inbox is shown, then the end changes nothing.
    for (let page = 2; page * INBOX_PICKER_PAGE_SIZE < INBOXES.length; page++) {
      act(() => picker.current?.onReachEnd())
    }
    expect(shownIds()).toHaveLength(INBOXES.length)
    act(() => picker.current?.onReachEnd())
    expect(shownIds()).toHaveLength(INBOXES.length)
  })

  test("names each inbox with its channel and draws its page avatar", () => {
    render()
    expect(picker.current?.options[0]).toMatchObject({
      value: "1",
      label: "Shop 1",
      description: "fields.messenger.label",
    })
    expect(picker.current?.options.every((option) => option.icon)).toBe(true)
  })

  test("reads the pictures once for every inbox, not page by page", () => {
    render()
    act(() => picker.current?.onReachEnd())
    const requested = new Set(mocks.avatarRequests.map((ids) => ids.join()))
    expect(requested).toEqual(
      new Set([INBOXES.map((inbox) => inbox.id).join()]),
    )
  })

  test("searches every inbox, not only the pages shown, and starts again from one page", () => {
    render()
    act(() => picker.current?.onReachEnd())
    act(() => picker.current?.onSearchValueChange("outlet 11"))
    // "Outlet 110" … "Outlet 119" are past the pages shown so far.
    expect(shownIds()).toEqual([
      "110",
      "111",
      "112",
      "113",
      "114",
      "115",
      "116",
      "117",
      "118",
      "119",
    ])
    act(() => picker.current?.onSearchValueChange(""))
    expect(shownIds()).toHaveLength(INBOX_PICKER_PAGE_SIZE)
  })

  test("keeps the same search and paging handlers across renders", () => {
    render()
    const first = picker.current
    render()
    expect(picker.current?.onSearchValueChange).toBe(first?.onSearchValueChange)
    expect(picker.current?.onReachEnd).toBe(first?.onReachEnd)
  })

  test("names a chosen inbox missing from the list by the given label, first", () => {
    render(["404", "2"])
    expect(picker.current?.options.slice(0, 2)).toMatchObject([
      { value: "404", label: "gone" },
      { value: "2", label: "Shop 2" },
    ])
  })

  test("lists the chosen inboxes first even when their page is not shown yet", () => {
    render(["120", "2"])
    expect(shownIds()?.slice(0, 2)).toEqual(["2", "120"])
    // The chosen ones do not use up the page.
    expect(shownIds()).toHaveLength(2 + INBOX_PICKER_PAGE_SIZE)
    expect(shownIds()?.filter((id) => id === "2")).toHaveLength(1)
  })
})
