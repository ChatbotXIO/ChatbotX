import { readFileSync } from "node:fs"
import { join } from "node:path"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { FullBleed } from "@/components/full-bleed"
import { BroadcastsListShell } from "@/features/broadcasts/components/broadcasts-list-shell"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@/features/broadcasts/components/broadcast-status-panel", () => ({
  BroadcastStatusPanel: () => null,
}))

vi.mock("@/features/broadcasts/components/broadcasts-toolbar", () => ({
  BroadcastsToolbar: () => null,
}))

/**
 * A `height` class here would be the bug this component exists to avoid: the
 * height is derived from the shell, never hand-copied as a viewport unit.
 */
const HEIGHT_CLASS = /(?:^|\s)h-/

const WORKSPACE_LAYOUT = join(
  process.cwd(),
  "src/app/space/[workspaceId]/layout.tsx",
)

/** `<main>` must be able to shrink to the cap, or the cap does nothing. */
const MAIN_CAN_SHRINK =
  /<main\s+className=\{`[^`]*\bmin-h-0\b[^`]*\$\{SHELL_CONTENT_CLASS\}/

/** All three banners, and only elements that render above the page. */
const BANNERS_WRAPPER =
  /data-workspace-banners="">\s*<ScheduledDeletionBanner[\s\S]*<SupportAccessBanner[\s\S]*<ExpiredBanner[^>]*\/>\s*<\/div>/

let container: HTMLDivElement | null = null
let root: Root | null = null

function renderFullBleed() {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <FullBleed>
        <div data-testid="page" />
      </FullBleed>,
    )
  })

  const el = container.firstElementChild
  expect(el).not.toBeNull()
  return el as HTMLElement
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  container?.remove()
  container = null
  root = null
})

describe("FullBleed", () => {
  test("grows into the shell's column instead of naming its own height", () => {
    const el = renderFullBleed()

    expect(el.className).toContain("flex-1")
    expect(el.className).toContain("min-h-0")
    expect(el.className).not.toMatch(HEIGHT_CLASS)
  })

  test("marks itself so the shell can cap its height", () => {
    const el = renderFullBleed()

    expect(el.hasAttribute("data-full-bleed")).toBe(true)
  })
})

/**
 * jsdom cannot parse `:has(>…)`, so these pin the class every bleeding surface
 * must carry; what it does on screen is checked in a browser.
 */
describe("shell bleed under a workspace banner", () => {
  const variant = "[main:has(>[data-workspace-banners]>*)_&]:mt-0"

  test("bleeds the Broadcasts list by the same rule as the other surfaces", () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(
        <BroadcastsListShell defaultPanelOpen={false}>
          <div />
        </BroadcastsListShell>,
      )
    })

    const classes = container.firstElementChild?.className.split(" ")
    expect(classes).toContain(variant)
    expect(classes).toContain("-m-4")
    expect(classes).toContain("md:-m-6")
    expect(classes).not.toContain("-m-6")
  })
})

/**
 * The shell half of the pair lives in an async Server Component that reaches
 * for the session, quota and integration services, so it cannot be rendered
 * here. These assertions still pin the two classes that make `FullBleed`'s
 * `flex-1` resolve to the viewport — drop either one and the inbox composer
 * silently falls below the fold on a short viewport, with no test to catch it.
 */
describe("workspace shell", () => {
  const source = readFileSync(WORKSPACE_LAYOUT, "utf8")

  test("caps itself at the viewport for full-bleed pages only", () => {
    expect(source).toContain("has-data-full-bleed:h-svh")
  })

  test("marks the banners apart, so a bleeding page can stay below them", () => {
    expect(source).toMatch(BANNERS_WRAPPER)
  })

  test("lets its content column shrink to that cap", () => {
    expect(source).toMatch(MAIN_CAN_SHRINK)
  })
})
