// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CreateMinigameTypeDialog } from "@/features/minigames/components/create-minigame-type-dialog"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

describe("CreateMinigameTypeDialog width", () => {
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

  test("stays inside the 1rem gutter on a phone and is 880px wide only from sm", () => {
    act(() =>
      root.render(
        <CreateMinigameTypeDialog
          onOpenChange={vi.fn()}
          open
          workspaceId="1"
        />,
      ),
    )

    const classes = Array.from(
      document.querySelector("[data-slot='dialog-content']")?.classList ?? [],
    )

    expect(classes).toContain("w-[calc(100%-2rem)]")
    expect(classes).toContain("sm:w-220")
    expect(classes).toContain("sm:max-w-[calc(100%-2rem)]")
    expect(classes).not.toContain("w-220")
    expect(classes).not.toContain("sm:max-w-none")
  })
})
