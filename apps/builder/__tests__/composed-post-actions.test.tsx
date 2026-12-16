// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  ACTION_BUTTON_CLASS,
  ACTION_ICON_CLASS,
  ComposedPostActions,
} from "@/features/social-posts/components/composed-post-actions"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("next/link", () => ({
  default: ({ children, ...props }: Record<string, unknown>) => (
    <a {...props}>{children as never}</a>
  ),
}))

let root: Root | undefined
let container: HTMLDivElement | undefined

const render = (
  overrides: Partial<Parameters<typeof ComposedPostActions>[0]> = {},
) => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <ComposedPostActions
        busy={false}
        canDelete
        canEdit
        canRetry
        duplicating={false}
        editHref="/edit"
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onRetry={vi.fn()}
        readOnly={false}
        {...overrides}
      />,
    )
  })
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
})

describe("ComposedPostActions", () => {
  test("shows edit, duplicate, retry and delete as small icon buttons", () => {
    const view = render()
    const controls = Array.from(
      view.querySelectorAll("a, button"),
    ) as HTMLElement[]

    expect(controls.map((c) => c.getAttribute("aria-label"))).toEqual([
      "actions.edit",
      "actions.duplicate",
      "actions.retry",
      "actions.delete",
    ])
    for (const control of controls) {
      expect(control.className).toContain(ACTION_BUTTON_CLASS)
      expect(control.className).not.toContain("size-9")
      expect(control.querySelector("svg")?.getAttribute("class")).toContain(
        ACTION_ICON_CLASS,
      )
    }
  })

  test("a post that is out is opened to look at, not to edit", () => {
    const view = render({ canDelete: false, canEdit: false })

    expect(view.querySelector("a")?.getAttribute("aria-label")).toBe(
      "actions.view",
    )
  })

  test("hides retry and delete when they do not apply", () => {
    const view = render({ canDelete: false, canRetry: false })

    expect(view.querySelectorAll("a, button")).toHaveLength(2)
  })

  test("a read-only workspace locks duplicate and retry; edit and delete stay open", () => {
    const view = render({ readOnly: true })
    const locked = Array.from(view.querySelectorAll("button")).filter(
      (button) => button.disabled,
    )

    expect(locked.map((button) => button.getAttribute("aria-label"))).toEqual([
      "actions.duplicate",
      "actions.retry",
    ])
    expect(view.querySelector("a")).not.toBeNull()
  })
})
