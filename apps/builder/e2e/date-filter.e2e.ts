import { expect, type Page, test } from "@playwright/test"
import { expectRows, openInbox, param, toolbarItem } from "./inbox"

// The suite runs the browser in UTC (playwright.config.ts), so the day
// boundaries and the hour window are read in UTC and every `from`, `to` and
// `timezone` below is predictable. The fixture conversations are created when
// the fixtures are set up: these specs expect that to have happened today and
// in the current month, as a local run does (docs/inbox-filters-testing.md).

const dateButton = (page: Page) => toolbarItem(page, "Date")
const popover = (page: Page) => page.getByRole("dialog")
const popoverButton = (page: Page, name: string) =>
  popover(page).getByRole("button", { name, exact: true })

/** The UTC calendar day `offset` days from today, as `yyyy-MM-dd`. */
const utcDay = (offset = 0): string => {
  const day = new Date()
  day.setUTCDate(day.getUTCDate() + offset)
  return day.toISOString().slice(0, 10)
}

/** A day of the open calendar, found by the `data-day` the browser writes (en-US: `m/d/yyyy`). */
const calendarDay = (page: Page, day: string) => {
  const [year, month, date] = day.split("-").map(Number)
  return popover(page).locator(
    `td:not([data-outside="true"]) button[data-day="${month}/${date}/${year}"]`,
  )
}

const openDatePopover = async (page: Page): Promise<void> => {
  await dateButton(page).click()
  await expect(popover(page)).toBeVisible()
}

const apply = async (page: Page): Promise<void> => {
  await popoverButton(page, "Filter").click()
  await expect(popover(page)).toBeHidden()
}

const emptyList = (page: Page) =>
  page.getByRole("status").filter({ hasText: "No conversations" })

test.describe("the date popover", () => {
  test("a preset is a draft until Filter, then the range is in the URL and the list", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)

    await popoverButton(page, "Last 60 days").click()
    await expect(popoverButton(page, "Last 60 days")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // Nothing is applied yet.
    expect(param(page, "dateField")).toBeNull()
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "false")

    await apply(page)

    await expect.poll(() => param(page, "dateField")).toBe("updated")
    expect(param(page, "from")).toBe(`${utcDay(-59)}T00:00:00+00:00`)
    expect(param(page, "to")).toBe(`${utcDay(1)}T00:00:00+00:00`)
    // No hour window: no hours and no timezone.
    expect(param(page, "hourFrom")).toBeNull()
    expect(param(page, "timezone")).toBeNull()
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "true")
    await expectRows(page, { present: ["eve", "ada"] })
  })

  test("a range of days before the conversations began leaves an empty list", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)
    await popoverButton(page, "Last month").click()
    await apply(page)

    await expect.poll(() => param(page, "dateField")).toBe("updated")
    await expect(emptyList(page)).toBeVisible()
  })

  test("Created with Today lists the conversations whose first message came today", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)
    await popoverButton(page, "Created").click()
    await popoverButton(page, "Today").click()
    await apply(page)

    await expect.poll(() => param(page, "dateField")).toBe("created")
    expect(param(page, "from")).toBe(`${utcDay()}T00:00:00+00:00`)
    expect(param(page, "to")).toBe(`${utcDay(1)}T00:00:00+00:00`)
    await expectRows(page, { present: ["eve", "ada"] })
  })

  test("two clicks on the calendar pick a day range that ends at the end of the last day", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)

    await calendarDay(page, utcDay()).click()
    await calendarDay(page, utcDay()).click()
    await apply(page)

    expect(param(page, "from")).toBe(`${utcDay()}T00:00:00+00:00`)
    expect(param(page, "to")).toBe(`${utcDay(1)}T00:00:00+00:00`)
    await expectRows(page, { present: ["eve"] })
  })

  test("an hour window is sent with the browser's timezone and shown before it is applied", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)
    await popoverButton(page, "Today").click()

    const start = popover(page).getByRole("slider", { name: "Start hour" })
    const end = popover(page).getByRole("slider", { name: "End hour" })
    await start.focus()
    for (let step = 0; step < 9; step += 1) {
      await page.keyboard.press("ArrowRight")
    }
    await end.focus()
    for (let step = 0; step < 7; step += 1) {
      await page.keyboard.press("ArrowLeft")
    }
    await expect(popover(page).getByText("09:00 – 17:00")).toBeVisible()
    await expect(popover(page).getByText(/\(UTC\)/)).toBeVisible()
    expect(param(page, "hourFrom")).toBeNull()

    await apply(page)

    await expect.poll(() => param(page, "hourFrom")).toBe("9")
    expect(param(page, "hourTo")).toBe("17")
    expect(param(page, "timezone")).toBe("UTC")
    // The list accepted the window: the rows depend on the time of day.
    await expect(page.getByText("These filters can't be applied.")).toHaveCount(
      0,
    )
  })

  test("a range the list would refuse is explained and cannot be applied", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)

    const previous = popover(page).getByRole("button", {
      name: /previous month/i,
    })
    const next = popover(page).getByRole("button", { name: /next month/i })
    for (let step = 0; step < 4; step += 1) {
      await previous.click()
    }
    await popover(page)
      .locator('td:not([data-outside="true"]) button[data-day]')
      .first()
      .click()
    for (let step = 0; step < 4; step += 1) {
      await next.click()
    }
    await calendarDay(page, utcDay()).click()

    await expect(popover(page).getByRole("alert")).toHaveText(
      "Updated dates can span at most 92 days. Pick a shorter range.",
    )
    await expect(popoverButton(page, "Filter")).toBeDisabled()

    // The same days are fine for Created.
    await popoverButton(page, "Created").click()
    await expect(popover(page).getByRole("alert")).toHaveCount(0)
    await expect(popoverButton(page, "Filter")).toBeEnabled()
  })

  test("Clear then Filter removes the date filter and keeps the others", async ({
    page,
  }) => {
    await openInbox(page, "?kind=direct")
    await openDatePopover(page)
    await popoverButton(page, "Today").click()
    await apply(page)
    await expect.poll(() => param(page, "dateField")).toBe("updated")

    await openDatePopover(page)
    await popoverButton(page, "Clear").click()
    await apply(page)

    await expect.poll(() => param(page, "dateField")).toBeNull()
    expect(param(page, "from")).toBeNull()
    expect(param(page, "to")).toBeNull()
    expect(param(page, "kind")).toBe("direct")
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "false")
  })

  test("All conversations clears the date filter too", async ({ page }) => {
    await openInbox(page)
    await openDatePopover(page)
    await popoverButton(page, "Today").click()
    await apply(page)
    await expect.poll(() => param(page, "dateField")).toBe("updated")

    await toolbarItem(page, /^All conversations/).click()

    await expect.poll(() => param(page, "dateField")).toBeNull()
    expect(param(page, "from")).toBeNull()
  })

  test("the popover opens on the applied range and back and forward restore it", async ({
    page,
  }) => {
    await openInbox(page)
    await openDatePopover(page)
    await popoverButton(page, "Last 7 days").click()
    await apply(page)
    await expect.poll(() => param(page, "dateField")).toBe("updated")

    await openDatePopover(page)
    await expect(popoverButton(page, "Last 7 days")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await page.keyboard.press("Escape")

    await page.goBack()
    await expect.poll(() => param(page, "dateField")).toBeNull()
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "false")
    await page.goForward()
    await expect.poll(() => param(page, "dateField")).toBe("updated")
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "true")
  })

  test("a shared link reproduces the range, and hand-edited hours the list would refuse are ignored", async ({
    page,
  }) => {
    const from = encodeURIComponent(`${utcDay(-6)}T00:00:00+00:00`)
    const to = encodeURIComponent(`${utcDay(1)}T00:00:00+00:00`)
    await openInbox(
      page,
      `?dateField=created&from=${from}&to=${to}&hourFrom=9&hourTo=17`,
    )

    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "true")
    await expectRows(page, { present: ["eve", "ada"] })
    await openDatePopover(page)
    await expect(popoverButton(page, "Last 7 days")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // Hours without a timezone are dropped, so the window shows the whole day.
    await expect(popover(page).getByText("00:00 – 24:00")).toBeVisible()
  })

  test("a link made in another timezone shows that zone until the range or the hours are edited", async ({
    page,
  }) => {
    const from = encodeURIComponent(`${utcDay(-6)}T00:00:00+09:00`)
    const to = encodeURIComponent(`${utcDay(1)}T00:00:00+09:00`)
    await openInbox(
      page,
      `?dateField=updated&from=${from}&to=${to}&hourFrom=9&hourTo=17&timezone=Asia/Tokyo`,
    )
    await openDatePopover(page)
    await expect(
      popover(page).getByText(
        "Hours are read in Asia/Tokyo, the timezone of this link.",
      ),
    ).toBeVisible()

    await popoverButton(page, "Today").click()
    await expect(
      popover(page).getByText("Hours are read in your timezone (UTC)."),
    ).toBeVisible()
  })

  test("a link with a range of one end only is the plain list", async ({
    page,
  }) => {
    await openInbox(page, "?dateField=created")
    await expect(dateButton(page)).toHaveAttribute("aria-pressed", "false")
    await expectRows(page, { present: ["eve", "ada", "cleo"] })
  })

  test("the popover opens and closes from the keyboard and returns focus to the icon", async ({
    page,
  }) => {
    await openInbox(page)
    await dateButton(page).focus()
    await page.keyboard.press("Enter")
    await expect(popover(page)).toBeVisible()
    await expect(popoverButton(page, "Updated")).toBeFocused()

    await page.keyboard.press("Escape")
    await expect(popover(page)).toBeHidden()
    await expect(dateButton(page)).toBeFocused()
  })
})

test.describe("the date popover on a narrow screen", () => {
  test.use({ viewport: { width: 320, height: 700 } })

  test("shows one month and fits the screen", async ({ page }) => {
    await openInbox(page)
    await dateButton(page).scrollIntoViewIfNeeded()
    await openDatePopover(page)

    await expect(popover(page).getByRole("grid")).toHaveCount(1)
    const box = await popover(page).boundingBox()
    expect(box?.x).toBeGreaterThanOrEqual(0)
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320)
    await expect(popoverButton(page, "Filter")).toBeVisible()
  })
})

test.describe("the date popover on a wide screen", () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test("shows two months", async ({ page }) => {
    await openInbox(page)
    await openDatePopover(page)
    await expect(popover(page).getByRole("grid")).toHaveCount(2)
  })
})
