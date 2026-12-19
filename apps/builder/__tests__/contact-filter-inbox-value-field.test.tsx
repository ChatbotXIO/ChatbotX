// @vitest-environment jsdom

import type { MultiSelectOption } from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lastProps: { current: undefined as Record<string, unknown> | undefined },
  avatarRequests: [] as (readonly string[])[],
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
const formValue = vi.hoisted(() => ({ current: [] as string[] }))
vi.mock("react-hook-form", () => ({ useWatch: () => formValue.current }))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxListState: () => ({
    status: "success",
    inboxes: [
      { id: "7", name: "Shop page", channel: "messenger" },
      { id: "8", name: "Outlet page", channel: "messenger" },
      { id: "9", name: "Shop number", channel: "whatsapp" },
    ],
  }),
}))
vi.mock("@/features/inboxes/hooks/use-inbox-avatars", () => ({
  useInboxAvatars: (_workspaceId: string, inboxIds: readonly string[]) => {
    mocks.avatarRequests.push(inboxIds)
    return new Map([["7", { inboxId: "7", avatar: "https://cdn.test/a.png" }]])
  },
}))
vi.mock("@chatbotx.io/ui/components/form/multi-select-field", () => ({
  MultiSelectField: (props: Record<string, unknown>) => {
    mocks.lastProps.current = props
    return null
  },
}))

const { InboxValueField } = await import(
  "../src/features/contact-filter/components/inbox-value-field"
)

describe("contact filter InboxValueField", () => {
  let container: HTMLDivElement
  let root: Root

  const shownOptions = () =>
    mocks.lastProps.current?.options as MultiSelectOption[]

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.avatarRequests.length = 0
    formValue.current = []
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("offers only the field's inboxes, each named with its channel and drawn with its page avatar", async () => {
    // The field already narrowed the inboxes to the chosen channel.
    await act(() => {
      root.render(
        <InboxValueField
          options={[
            { label: "Shop page", value: "7" },
            { label: "Outlet page", value: "8" },
          ]}
        />,
      )
    })

    expect(mocks.lastProps.current?.name).toBe("value")
    expect(
      shownOptions().map(({ value, label, description }) => ({
        value,
        label,
        description,
      })),
    ).toEqual([
      { value: "7", label: "Shop page", description: "fields.messenger.label" },
      {
        value: "8",
        label: "Outlet page",
        description: "fields.messenger.label",
      },
    ])
    // Pictures are read for the offered inboxes only.
    expect(mocks.avatarRequests.at(-1)).toEqual(["7", "8"])

    const Icon = shownOptions()[0]?.icon
    const host = document.createElement("div")
    const iconRoot = createRoot(host)
    await act(() => {
      iconRoot.render(Icon ? <Icon className="me-2 h-4 w-4" /> : null)
    })
    expect(host.querySelector('[data-slot="avatar"]')).not.toBeNull()
    // Sized and spaced by the caller like any option icon, so a chip keeps
    // its height; no corner mark at that size.
    const box = host.firstElementChild
    expect(box?.className).toContain("me-2 h-4 w-4")
    expect(box?.className).not.toContain("h-6")
    expect(box?.children).toHaveLength(1)
    act(() => iconRoot.unmount())
  })

  test("keeps a chip for every chosen inbox: one of another channel by its name, a removed one as removed", async () => {
    formValue.current = ["9", "404"]
    await act(() => {
      root.render(
        <InboxValueField options={[{ label: "Shop page", value: "7" }]} />,
      )
    })
    expect(
      shownOptions().map(({ value, label }) => ({ value, label })),
    ).toEqual([
      { value: "404", label: "inboxFilters.filterBy.inboxRemoved" },
      { value: "9", label: "Shop number" },
      { value: "7", label: "Shop page" },
    ])
  })
})
