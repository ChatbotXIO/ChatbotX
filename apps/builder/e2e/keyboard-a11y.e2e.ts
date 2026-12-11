import AxeBuilder from "@axe-core/playwright"
import { expect, type Page, test } from "@playwright/test"
import {
  allItem,
  funnelButton,
  handledByButton,
  openFunnelField,
  openInbox,
  param,
  searchBox,
  tagsButton,
  toolbarItem,
} from "./inbox"

type AxeViolations = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"]

/** Rule, impact and the elements hit: what a person needs to find the problem. */
const summarize = (violations: AxeViolations) =>
  violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map((node) => node.target.join(" ")),
  }))

// The scan covers the conversation list pane (its toolbar and rows) and the
// open popover. A whole-page scan also reports problems that predate the
// filters and sit outside them (docs/inbox-filters-testing.md lists them); they
// are excluded by selector, not by switching rules off: the unnamed controls of
// the list header (the Create contact icon button) and the relative times of the rows (low contrast).
// The header's funnel button has an accessible name and stays in the scan.
// The app sidebar is outside the pane.
const LIST_PANE = 'form:has([aria-label="Quick filters"])'
const PRE_EXISTING_OFFENDERS = [
  `${LIST_PANE} > div:first-child > button:not([aria-label])`,
  ".text-neutral-400",
]

// Base UI renders two focus guards next to every open non-modal menu or
// popover, in the place the component is declared (here, inside the toolbar):
// `<span tabindex="0" aria-hidden="true" data-base-ui-focus-guard>`, visually
// hidden (`@base-ui/react/utils/FocusGuard`). They are focusable and hidden
// from assistive technology on purpose: focus that lands on one is handed back
// into the popup, which is how the focus trap works (`FloatingFocusManager`),
// so axe's `aria-hidden-focus` rule flags a library artefact, not our markup.
// Excluded by exactly that selector, not by switching the rule off.
const LIBRARY_FOCUS_GUARDS =
  'span[data-base-ui-focus-guard][aria-hidden="true"]'

/** Scans the list pane and the one popover or menu that is open (`openLayer`). */
const scanFilterControls = async (
  page: Page,
  openLayer = '[role="dialog"]',
) => {
  const INCLUDED = [LIST_PANE, openLayer]
  // axe fails only when no included selector matches; a partial miss would
  // silently scan less.
  for (const selector of INCLUDED) {
    await expect(page.locator(selector).first()).toBeVisible()
  }
  const scan = new AxeBuilder({ page }).withTags(WCAG_TAGS)
  for (const selector of INCLUDED) {
    scan.include(selector)
  }
  for (const selector of [...PRE_EXISTING_OFFENDERS, LIBRARY_FOCUS_GUARDS]) {
    scan.exclude(selector)
  }
  return summarize((await scan.analyze()).violations)
}

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]

test.describe("keyboard and accessibility", () => {
  test("the toolbar is one Tab stop per icon, in order, and keys apply filters", async ({
    page,
  }) => {
    await openInbox(page)

    // The header comes first: the search box, Handled by, Create contact and
    // the funnel, then the toolbar.
    await searchBox(page).focus()
    await page.keyboard.press("Tab")
    await expect(handledByButton(page)).toBeFocused()
    for (let stop = 0; stop < 2; stop++) {
      await page.keyboard.press("Tab")
    }
    await expect(funnelButton(page)).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(allItem(page)).toBeFocused()
    for (const name of [
      "Unread",
      "Comments",
      "Messages",
      "Reviews",
      "Phone",
      "Email",
      "Unreplied",
      "Date",
      "Source",
      "Tasks",
      "Filter by tags",
    ]) {
      await page.keyboard.press("Tab")
      await expect(toolbarItem(page, name)).toBeFocused()
    }

    await toolbarItem(page, "Unread").focus()
    await page.keyboard.press("Enter")
    await expect.poll(() => param(page, "unread")).toBe("true")
    await expect(toolbarItem(page, "Unread")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

  test("the Unreplied menu opens with a key, picks with arrows and closes with Escape", async ({
    page,
  }) => {
    await openInbox(page)
    const unreplied = toolbarItem(page, "Unreplied")

    await unreplied.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("menu")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toBeHidden()
    await expect(unreplied).toBeFocused()

    // Opened with a key, the menu focuses its first option: one arrow reaches "Waiting longest".
    await page.keyboard.press("Enter")
    await expect(
      page.getByRole("menuitemradio", { name: "Newest first" }),
    ).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(
      page.getByRole("menuitemradio", { name: "Waiting longest" }),
    ).toBeFocused()
    await page.keyboard.press("Enter")
    await expect.poll(() => param(page, "order")).toBe("waitingLongest")
    await expect(unreplied).toBeFocused()
  })

  test("the Messages menu opens with a key on its first option and closes with Escape", async ({
    page,
  }) => {
    await openInbox(page)
    const messages = toolbarItem(page, "Messages")

    await messages.focus()
    await page.keyboard.press("Enter")
    // A menu opened from the keyboard starts on its first option; opening applies nothing.
    await expect(
      page.getByRole("menuitemradio", { name: "All", exact: true }),
    ).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toBeHidden()
    await expect(messages).toBeFocused()
  })

  test("Source and Tags open from the keyboard and close with Escape", async ({
    page,
  }) => {
    await openInbox(page)

    await toolbarItem(page, "Source").focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toBeHidden()
    await expect(toolbarItem(page, "Source")).toBeFocused()

    await tagsButton(page).focus()
    await page.keyboard.press("Enter")
    await expect(
      page.getByRole("tablist", { name: "Filter by tags" }),
    ).toBeVisible()
    await page.getByRole("tab", { name: "Has tags" }).focus()
    await page.keyboard.press("ArrowDown")
    await expect(page.getByRole("tab", { name: "Excludes tags" })).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(tagsButton(page)).toBeFocused()
  })

  test("the funnel opens from the keyboard and closes with Escape", async ({
    page,
  }) => {
    await openInbox(page)

    await funnelButton(page).focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toBeHidden()
    await expect(funnelButton(page)).toBeFocused()
  })

  test("the toolbar with the Tags popover open has no WCAG A or AA violations in the list", async ({
    page,
  }) => {
    await openInbox(page, "?unread=true")
    await tagsButton(page).click()
    await expect(
      page.getByRole("tablist", { name: "Filter by tags" }),
    ).toBeVisible()

    expect(await scanFilterControls(page)).toEqual([])
  })

  test("the toolbar with the Messages menu open has no WCAG A or AA violations in the list", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Messages").focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("menu")).toBeVisible()

    expect(await scanFilterControls(page, '[role="menu"]')).toEqual([])
  })

  test("the header with the Handled by menu open has no WCAG A or AA violations in the list", async ({
    page,
  }) => {
    await openInbox(page)
    await handledByButton(page).click()
    await expect(page.getByRole("menu")).toBeVisible()

    expect(await scanFilterControls(page, '[role="menu"]')).toEqual([])
  })

  for (const field of ["Assignee", "Orders"] as const) {
    test(`the toolbar with the funnel's ${field} dropdown open has no WCAG A or AA violations in the list`, async ({
      page,
    }) => {
      await openInbox(page)
      await openFunnelField(page, field)

      expect(await scanFilterControls(page)).toEqual([])
    })
  }

  test("the toolbar with the Source popover open has no WCAG A or AA violations in the list", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Source").click()
    await expect(page.getByRole("dialog")).toBeVisible()

    expect(await scanFilterControls(page)).toEqual([])
  })
})
