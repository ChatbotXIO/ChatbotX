import { expect, type Locator, type Page } from "@playwright/test"
import {
  contactName,
  inboxPath,
  type RowKey,
  readFixtureState,
} from "./fixtures/environment"

/**
 * A window tall enough to render every row of the fixture's unfiltered list at
 * once (about 25 rows of 72 px after the review threads): the list is
 * virtualised, so a row below the fold is not in the page to be found or counted.
 */
export const FULL_LIST_VIEWPORT = { width: 1280, height: 3000 } as const

/** The icon group under the conversation list's header ("Quick filters"). */
export const toolbar = (page: Page): Locator =>
  page.getByRole("group", { name: "Quick filters" })

export const toolbarItem = (page: Page, name: string | RegExp): Locator =>
  toolbar(page).getByRole("button", { name })

/**
 * Opens a toolbar item's submenu with the keyboard, after the mouse has left
 * the icon and a menu it opened by hovering is dismissed. A mouse click on the
 * icon applies the item's default option instead of choosing one.
 */
export const openToolbarMenu = async (
  page: Page,
  name: string,
): Promise<void> => {
  await page.mouse.move(640, 560)
  // A menu opened by hovering stays open until it is dismissed.
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toBeHidden()
  await toolbarItem(page, name).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
}

export const allItem = (page: Page): Locator =>
  toolbarItem(page, /^All conversations/)

/** The Tags icon at the end of the toolbar row (named "Filter by tags", with its count while active). */
export const tagsButton = (page: Page): Locator =>
  toolbarItem(page, /^Filter by tags/)

/** The funnel in the list header (named "Filters", with its count while active). */
export const funnelButton = (page: Page): Locator =>
  page.getByRole("button", { name: /^Filters/ })

/** The search box: always shown, the first control of the list header. */
export const searchBox = (page: Page): Locator =>
  page.locator(
    'form:has([aria-label="Quick filters"]) > div:first-child input[name="keyword"]',
  )

/** The Handled by icon right of the search box (named "Handled by: <option>"); the only header control besides the funnel and Create contact that opens a menu. */
export const handledByButton = (page: Page): Locator =>
  page.getByRole("button", { name: /^Handled by/ })

/** Picks `name` (All, Bot or Human) in the header's Handled by menu. */
export const pickHandledBy = async (
  page: Page,
  name: "All" | "Bot" | "Human",
): Promise<void> => {
  await handledByButton(page).click()
  await page.getByRole("menuitemradio", { name, exact: true }).click()
}

/** Opens the funnel's panel. */
export const openFunnel = async (page: Page): Promise<Locator> => {
  await funnelButton(page).click()
  const panel = page.locator('[data-slot="popover-content"]')
  await expect(panel).toBeVisible()
  return panel
}

/**
 * Opens the funnel and the dropdown of one of its picker fields (Assignee or
 * Orders): a labelled select-like trigger, named by its label. Returns the
 * dropdown.
 */
export const openFunnelField = async (
  page: Page,
  field: "Assignee" | "Orders",
): Promise<Locator> => {
  const panel = await openFunnel(page)
  // Named by its label followed by the choice it shows ("Assignee All").
  const trigger = panel.getByRole("button", { name: new RegExp(`^${field} `) })
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  const dropdown = page.getByRole("dialog", { name: field, exact: true })
  await expect(dropdown).toBeVisible()
  return dropdown
}

/** A conversation row, found by its contact's name. */
export const row = (page: Page, key: RowKey): Locator =>
  page.getByText(contactName(key), { exact: true })

export const openInbox = async (page: Page, query = ""): Promise<void> => {
  await page.goto(`${inboxPath(readFixtureState().workspaceId)}${query}`)
  await expect(toolbar(page)).toBeVisible()
}

/**
 * Waits for the list to show `present` and then checks `absent` is not
 * there: the presence check proves the new list has rendered, so the absence
 * check cannot pass on the old one.
 */
export const expectRows = async (
  page: Page,
  rows: { present: readonly RowKey[]; absent?: readonly RowKey[] },
): Promise<void> => {
  for (const key of rows.present) {
    await expect(row(page, key).first()).toBeVisible()
  }
  for (const key of rows.absent ?? []) {
    await expect(row(page, key)).toHaveCount(0)
  }
}

/** Each of these rows is listed exactly once (a duplicate fixture must not pass as a match). */
export const expectUniqueRows = async (
  page: Page,
  keys: readonly RowKey[],
): Promise<void> => {
  for (const key of keys) {
    await expect(row(page, key)).toHaveCount(1)
  }
}

/** The value of a query parameter of the current URL (`null` when absent). */
export const param = (page: Page, name: string): string | null =>
  new URL(page.url()).searchParams.get(name)

/** Every value of a parameter that repeats its key (`websiteUrls=a&websiteUrls=b`). */
export const paramAll = (page: Page, name: string): string[] =>
  new URL(page.url()).searchParams.getAll(name)
