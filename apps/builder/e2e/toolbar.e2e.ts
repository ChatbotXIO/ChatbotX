import { expect, type Page, test } from "@playwright/test"
import { contactName } from "./fixtures/environment"
import {
  allItem,
  expectRows,
  FULL_LIST_VIEWPORT,
  funnelButton,
  handledByButton,
  openFunnel,
  openInbox,
  openToolbarMenu,
  param,
  pickHandledBy,
  row,
  searchBox,
  tagsButton,
  toolbar,
  toolbarItem,
} from "./inbox"

/** The left and right edges of every icon of the row, in page pixels. */
const iconEdges = (page: Page) =>
  toolbar(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect()
        return { left: box.left, right: box.right, width: box.width }
      }),
    )

const gapsOf = (edges: { left: number; right: number }[]) =>
  edges.slice(1).map((edge, index) => edge.left - (edges[index]?.right ?? 0))

test.describe("filter toolbar", () => {
  test("Unread lists only unread conversations and is a toggle in the URL", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Unread").click()

    await expect(page).toHaveURL(/unread=true/)
    await expect(toolbarItem(page, "Unread")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["eve", "ada", "dan"],
      absent: ["cleo", "ben"],
    })

    await toolbarItem(page, "Unread").click()
    await expect(page).not.toHaveURL(/unread=/)
    await expectRows(page, { present: ["cleo", "ben"] })
  })

  test("the open conversation stays in the thread but is not a row of a list it does not match", async ({
    page,
  }) => {
    await openInbox(page)
    // Ben is read, so opening him changes nothing in the fixtures, and the
    // Unread filter excludes him.
    await row(page, "ben").first().click()
    await expect.poll(() => param(page, "conversationId")).not.toBeNull()
    const openId = param(page, "conversationId")
    const moreOptions = page.getByRole("button", { name: "More options" })
    await expect(moreOptions).toBeVisible()
    const listRow = page
      .locator("[data-item-index]")
      .filter({ hasText: contactName("ben") })
    await expect(listRow).toHaveCount(1)

    await toolbarItem(page, "Unread").click()
    await expectRows(page, { present: ["eve"], absent: ["cleo"] })

    // The list returned only the unread rows: Ben is not one of them.
    await expect(listRow).toHaveCount(0)
    // The thread did not lose him: header actions, and the link.
    await expect(moreOptions).toBeVisible()
    expect(param(page, "conversationId")).toBe(openId)

    await toolbarItem(page, "Unread").click()
    await expect(page).not.toHaveURL(/unread=/)
    await expect(listRow).toHaveCount(1)
    await expect(moreOptions).toBeVisible()
  })

  test("Comments and Messages are toggles that exclude each other", async ({
    page,
  }) => {
    // Tall enough that every row of the list is rendered (the list is virtualised: a row below the fold is not in the page).
    await page.setViewportSize(FULL_LIST_VIEWPORT)
    await openInbox(page)

    // The comment authors also have a direct conversation (creating a contact
    // on a Messenger inbox adds one: packages/business/src/contact/
    // create-with-inbox.ts), so each of them has two rows in the full list and
    // one in each kind: counting rows is what tells a working filter from one
    // that returns everything.
    await toolbarItem(page, "Comments").click()
    await expect(page).toHaveURL(/kind=comment/)
    await expectRows(page, {
      present: ["fay", "gus"],
      absent: ["eve", "ada", "cleo", "ben", "dan"],
    })
    await expect(row(page, "fay")).toHaveCount(1)
    await expect(row(page, "gus")).toHaveCount(1)

    await toolbarItem(page, "Messages").click()
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expectRows(page, {
      present: ["eve", "ada", "cleo", "ben", "dan", "fay", "gus"],
    })
    await expect(row(page, "fay")).toHaveCount(1)
    await expect(row(page, "gus")).toHaveCount(1)

    await toolbarItem(page, "Messages").click()
    await expect(page).not.toHaveURL(/kind=/)
    await expect(row(page, "fay")).toHaveCount(2)
  })

  test("Unreplied offers newest first, waiting longest and read-not-replied", async ({
    page,
  }) => {
    // Tall enough that every row of the list is rendered: "Waiting longest"
    // lists the review threads (the oldest unanswered rows) above these three.
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    // A mouse click on the icon applies the default option.
    await toolbarItem(page, "Unreplied").click()
    await expect.poll(() => param(page, "replyState")).toBe("unreplied")
    await expectRows(page, {
      present: ["eve", "ada", "cleo"],
      absent: ["ben", "dan"],
    })

    // A key press only opens the menu; the filter changes through an option.
    await openToolbarMenu(page, "Unreplied")
    await page.getByRole("menuitemradio", { name: "Waiting longest" }).click()
    await expect.poll(() => param(page, "order")).toBe("waitingLongest")
    // The customer whose latest message has waited longest comes first: eve, ada, cleo.
    await expect(page.getByText(/^E2E (Eve|Ada|Cleo)$/)).toHaveText([
      "E2E Eve",
      "E2E Ada",
      "E2E Cleo",
    ])

    await openToolbarMenu(page, "Unreplied")
    await page.getByRole("menuitemradio", { name: "Read, not replied" }).click()
    await expect.poll(() => param(page, "replyState")).toBe("readNoReply")
    await expect.poll(() => param(page, "order")).toBeNull()
    await expectRows(page, {
      present: ["cleo"],
      absent: ["eve", "ada", "dan", "ben"],
    })

    // Picking the selected option turns the item off, without "All".
    await openToolbarMenu(page, "Unreplied")
    await page.getByRole("menuitemradio", { name: "Read, not replied" }).click()
    await expect.poll(() => param(page, "replyState")).toBeNull()
    await expect(toolbarItem(page, "Unreplied")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expect(row(page, "ben").first()).toBeVisible()
  })

  test("All conversations clears every filter", async ({ page }) => {
    // Tall enough that every row of the list is rendered (the list is virtualised: a row below the fold is not in the page).
    await page.setViewportSize(FULL_LIST_VIEWPORT)
    await openInbox(page, "?unread=true&kind=direct&replyState=unreplied")
    await expect(allItem(page)).toHaveAttribute("aria-pressed", "false")

    await allItem(page).click()

    await expect(page).not.toHaveURL(/unread=|kind=|replyState=/)
    await expect(allItem(page)).toHaveAttribute("aria-pressed", "true")
    await expectRows(page, { present: ["eve", "ben", "gus"] })
  })

  const ICON_NAMES = [
    /^All conversations/,
    "Unread",
    "Comments",
    "Messages",
    "Reviews",
    "Phone",
    "Email",
    "Unreplied",
    "Date",
    "Source",
    "Tasks: All",
    "Filter by tags",
  ]

  test("the row lists the icons in order, Tags last, and the header is the search box, Handled by, Create contact and the funnel", async ({
    page,
  }) => {
    await openInbox(page)
    const icons = toolbar(page).getByRole("button")
    await expect(icons).toHaveCount(ICON_NAMES.length)
    for (const [index, name] of ICON_NAMES.entries()) {
      await expect(icons.nth(index)).toHaveAccessibleName(name)
    }
    // The header is the search box (always shown), the Handled by icon, Create
    // contact and the funnel: no select and no search toggle.
    await expect(searchBox(page)).toBeVisible()
    await expect(handledByButton(page)).toBeVisible()
    await expect(
      page.locator(
        'form:has([aria-label="Quick filters"]) > div:first-child [data-slot="select-trigger"]',
      ),
    ).toHaveCount(0)
    await expect(
      page.locator(
        'form:has([aria-label="Quick filters"]) > div:first-child button:has(svg.lucide-search)',
      ),
    ).toHaveCount(0)
    await expect(funnelButton(page)).toBeVisible()
    await expect(page.getByRole("button", { name: /^Filter by$/ })).toHaveCount(
      0,
    )
  })

  /** Pins the row's container to `width` px, whatever the pane is, and waits until the row has re-measured. */
  const setRowWidth = async (page: Page, width: number) => {
    await toolbar(page)
      .locator("..")
      .evaluate((element, px) => {
        element.style.width = `${px}px`
      }, width)
    await expect
      .poll(() => toolbar(page).evaluate((element) => element.clientWidth))
      .toBeGreaterThanOrEqual(width - 12)
  }

  const rowSize = (page: Page) =>
    toolbar(page).evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }))

  /** The fade markers are set by a ResizeObserver callback and a React commit: assert them with retries, never by one read. */
  const expectFades = async (
    page: Page,
    fades: { start: boolean; end: boolean },
  ) => {
    for (const [side, isOn] of [
      ["data-fade-start", fades.start],
      ["data-fade-end", fades.end],
    ] as const) {
      if (isOn) {
        await expect(toolbar(page)).toHaveAttribute(side, "")
      } else {
        await expect(toolbar(page)).not.toHaveAttribute(side, "")
      }
    }
  }

  /** The app sidebar's cookie: it decides how much of the window the panes get (3 rem collapsed, 16 rem expanded). */
  const setSidebar = async (
    page: Page,
    baseURL: string | undefined,
    isOpen: boolean,
  ) => {
    await page
      .context()
      .addCookies([
        { name: "sidebar_state", value: String(isOpen), url: baseURL ?? "" },
      ])
  }

  test("a row with room spreads 32 px icons evenly, with no scrolling and no fade", async ({
    page,
  }) => {
    await openInbox(page)
    await setRowWidth(page, 600)

    await expectFades(page, { start: false, end: false })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth)
    const edges = await iconEdges(page)
    for (const edge of edges) {
      expect(edge.width).toBeCloseTo(32, 0)
    }
    const gaps = gapsOf(edges)
    // Equal space between every pair.
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1.5)
    expect(Math.min(...gaps)).toBeGreaterThan(2.5)
  })

  test("a row a little too narrow shrinks the icons (24 px at least) instead of scrolling", async ({
    page,
  }) => {
    await openInbox(page)
    await setRowWidth(page, 340)

    await expectFades(page, { start: false, end: false })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1)
    for (const edge of await iconEdges(page)) {
      expect(edge.width).toBeGreaterThanOrEqual(23.5)
      expect(edge.width).toBeLessThan(32)
    }
  })

  test("a row narrower than 12 icons at 24 px scrolls, fades the side that hides icons and still reaches Tags", async ({
    page,
  }) => {
    await openInbox(page)
    await setRowWidth(page, 220)

    // Scrolled to the start: icons are hidden at the end only.
    await expectFades(page, { start: false, end: true })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeGreaterThan(size.clientWidth)
    for (const edge of await iconEdges(page)) {
      expect(edge.width).toBeCloseTo(24, 0)
    }

    // Keyboard focus scrolls the icon at the end into view, and the fade moves to the other side.
    await tagsButton(page).focus()
    await expect(tagsButton(page)).toBeInViewport()
    await expectFades(page, { start: true, end: false })
  })

  test("a focused icon in the middle of an overflowing row is scrolled clear of the fade", async ({
    page,
  }) => {
    await openInbox(page)
    await setRowWidth(page, 220)
    await expectFades(page, { start: false, end: true })
    const fadePx = 20 // 1.25rem

    // `focus()` alone lets Chromium centre the icon first, which in a 220 px
    // row (72 px of scroll) clamps to the far end and hides nothing at the end.
    // Without that scroll, only the toolbar's own scroll-into-view runs: the
    // icon (x 218-242) must end up 20 px (the fade) inside the right edge, that
    // is at a scroll of 42 px, with icons still hidden on both sides.
    await toolbarItem(page, "Source").evaluate((element) =>
      element.focus({ preventScroll: true }),
    )
    await expect(toolbarItem(page, "Source")).toBeFocused()
    await expectFades(page, { start: true, end: true })

    const row = await toolbar(page).boundingBox()
    const icon = await toolbarItem(page, "Source").boundingBox()
    expect(icon?.x ?? 0).toBeGreaterThanOrEqual((row?.x ?? 0) + fadePx - 1)
    expect((icon?.x ?? 0) + (icon?.width ?? 0)).toBeLessThanOrEqual(
      (row?.x ?? 0) + (row?.width ?? 0) - fadePx + 1,
    )
  })

  // The numbers (docs/inbox-filters.md): the list pane is 25 % of the window
  // minus the app sidebar, minus 24 px of padding; the row needs 12 x 24 px of
  // icons and 4 px of padding, 292 px. With the sidebar collapsed (48 px) that
  // is a window of 1312 px or more, expanded (256 px) 1520 px or more.
  test("with the sidebar collapsed, 1280 px is below the threshold: the row scrolls with a fade", async ({
    page,
    baseURL,
  }) => {
    await setSidebar(page, baseURL, false)
    await page.setViewportSize({ width: 1280, height: 720 })
    await openInbox(page)

    await expectFades(page, { start: false, end: true })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeGreaterThan(size.clientWidth)
  })

  test("with the sidebar collapsed, every icon is inside the row at 1366 px without scrolling", async ({
    page,
    baseURL,
  }) => {
    await setSidebar(page, baseURL, false)
    await page.setViewportSize({ width: 1366, height: 768 })
    await openInbox(page)

    await expectFades(page, { start: false, end: false })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1)
    const row = await toolbar(page).boundingBox()
    for (const edge of await iconEdges(page)) {
      expect(edge.left).toBeGreaterThanOrEqual((row?.x ?? 0) - 1)
      expect(edge.right).toBeLessThanOrEqual(
        (row?.x ?? 0) + (row?.width ?? 0) + 1,
      )
    }
  })

  test("with the sidebar expanded, 1440 px is below the threshold: the row scrolls with a fade", async ({
    page,
    baseURL,
  }) => {
    await setSidebar(page, baseURL, true)
    await page.setViewportSize({ width: 1440, height: 800 })
    await openInbox(page)

    await expectFades(page, { start: false, end: true })
    const size = await rowSize(page)
    expect(size.scrollWidth).toBeGreaterThan(size.clientWidth)
  })

  test("a menu icon shows the selected option in its icon and its name", async ({
    page,
  }) => {
    await openInbox(page)
    const phone = toolbarItem(page, "Phone")
    await expect(phone).toHaveAccessibleName("Phone")
    await expect(phone.locator("svg")).toHaveClass(/lucide-phone(?!-)/)

    await openToolbarMenu(page, "Phone")
    await page.getByRole("menuitemradio", { name: "No phone number" }).click()

    await expect(phone).toHaveAccessibleName("Phone: No phone number")
    await expect(phone.locator("svg")).toHaveClass(/lucide-phone-off/)
    await expect(phone).toHaveAttribute("aria-pressed", "true")

    // Tasks names its default, All, while it is not lit.
    await expect(toolbarItem(page, "Tasks")).toHaveAccessibleName("Tasks: All")
    await expect(toolbarItem(page, "Tasks")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })

  test("All conversations clears the funnel and the row but keeps the search text", async ({
    page,
  }) => {
    await openInbox(page, "?unread=true")
    await searchBox(page).fill("Eve")
    await toolbarItem(page, "Messages").click()
    await pickHandledBy(page, "Human")
    await expect.poll(() => param(page, "botCategory")).toBe("human")
    const panel = await openFunnel(page)
    await panel.getByRole("button", { name: /^Assignee/ }).click()
    await page.getByRole("checkbox", { name: "Unassigned" }).click()
    await expect.poll(() => param(page, "assignedIds")).toBe("unassigned")
    await page.keyboard.press("Escape")
    await expect(funnelButton(page)).toHaveAccessibleName(/^Filters \(1/)

    await allItem(page).click()

    await expect(page).not.toHaveURL(/unread=|assignedIds=/)
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
    // Messages and Handled by are cleared too; the search text stays.
    await expect(page).not.toHaveURL(/kind=|botCategory=/)
    await expect(handledByButton(page)).toHaveAccessibleName("Handled by: All")
    await expect(searchBox(page)).toHaveValue("Eve")
  })
})
