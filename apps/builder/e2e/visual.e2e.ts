import { existsSync } from "node:fs"
import path from "node:path"
import { expect, type Page, test } from "@playwright/test"
import { REVIEWS, type ReviewKey } from "./fixtures/environment"
import {
  funnelButton,
  handledByButton,
  openFunnelField,
  openInbox,
  tagsButton,
  toolbar,
  toolbarItem,
} from "./inbox"

const VIEWPORTS = [
  { name: "320", width: 320, height: 700 },
  { name: "768", width: 768, height: 900 },
  { name: "1024", width: 1024, height: 800 },
  { name: "1440", width: 1440, height: 900 },
] as const

const popover = (page: Page) => page.getByRole("dialog")

/** Post cards show their publish date in the local format; it is not part of the design. */
const dates = (page: Page) => [page.getByText(/\d{1,2}\/\d{1,2}\/\d{2,4}/)]

const BASELINE_FOLDER = path.join(
  import.meta.dirname,
  "__screenshots__",
  process.platform,
)

// Screenshots depend on the OS font stack, so each platform has its own
// baselines (docs/inbox-filters-testing.md). Without them the tests are
// reported as skipped, never as passed.
const hasNoBaselines =
  !existsSync(BASELINE_FOLDER) && process.env.E2E_UPDATE_BASELINES !== "1"

for (const viewport of VIEWPORTS) {
  test.describe(`viewport ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } })
    test.skip(hasNoBaselines, `no screenshot baselines for ${process.platform}`)

    test("toolbar", async ({ page }) => {
      await openInbox(page)
      await expect(toolbar(page).locator("..")).toHaveScreenshot(
        `toolbar-${viewport.name}.png`,
      )
    })

    test("toolbar with filters on", async ({ page }) => {
      await openInbox(page, "?unread=true&kind=direct&replyState=unreplied")
      await expect(toolbarItem(page, "Unreplied")).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      // The group scrolls sideways when narrow: bring the active items into view.
      await toolbarItem(page, "Unreplied").scrollIntoViewIfNeeded()
      await expect(toolbar(page).locator("..")).toHaveScreenshot(
        `toolbar-active-${viewport.name}.png`,
      )
    })

    test("toolbar with Messages on, AI handed over", async ({ page }) => {
      await openInbox(page, "?kind=direct&providerAiState=handedOver")
      await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
        "Messages: AI handed over",
      )
      await toolbarItem(page, "Messages").scrollIntoViewIfNeeded()
      await expect(toolbar(page).locator("..")).toHaveScreenshot(
        `toolbar-active-messages-ai-${viewport.name}.png`,
      )
    })

    test("header with Handled by Human: the icon tinted, beside the search box", async ({
      page,
    }) => {
      await openInbox(page, "?botCategory=human")
      await expect(handledByButton(page)).toHaveAccessibleName(
        "Handled by: Human",
      )
      await expect(
        page.locator(
          'form:has([aria-label="Quick filters"]) > div:first-child',
        ),
      ).toHaveScreenshot(`header-handled-by-${viewport.name}.png`)
    })

    test("Handled by menu", async ({ page }) => {
      await openInbox(page)
      await handledByButton(page).click()
      await expect(page.getByRole("menu")).toBeVisible()
      await expect(page.getByRole("menu")).toHaveScreenshot(
        `handled-by-menu-${viewport.name}.png`,
      )
    })

    test("toolbar with Reviews on", async ({ page }) => {
      await openInbox(page, "?kind=review&recommendation=positive")
      await expect(toolbarItem(page, "Reviews")).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      await toolbarItem(page, "Reviews").scrollIntoViewIfNeeded()
      await expect(toolbar(page).locator("..")).toHaveScreenshot(
        `toolbar-active-reviews-${viewport.name}.png`,
      )
    })

    test("Unreplied menu", async ({ page }) => {
      await openInbox(page)
      await toolbarItem(page, "Unreplied").focus()
      await page.keyboard.press("Enter")
      await expect(page.getByRole("menu")).toBeVisible()
      // The menu alone: the list rows around it depend on the fixture's
      // history (which conversation is on top, how old each row is).
      await expect(page.getByRole("menu")).toHaveScreenshot(
        `unreplied-menu-${viewport.name}.png`,
      )
    })

    for (const [item, shot] of [
      ["Comments", "comments-menu"],
      ["Reviews", "reviews-menu"],
      ["Messages", "messages-menu"],
      ["Phone", "phone-menu"],
      ["Email", "email-menu"],
      ["Tasks", "tasks-menu"],
    ] as const) {
      test(`${item} menu`, async ({ page }) => {
        await openInbox(page)
        await toolbarItem(page, item).focus()
        await page.keyboard.press("Enter")
        await expect(page.getByRole("menu")).toBeVisible()
        await expect(page.getByRole("menu")).toHaveScreenshot(
          `${shot}-${viewport.name}.png`,
        )
      })
    }

    test("Source popover", async ({ page }) => {
      await openInbox(page)
      await toolbarItem(page, "Source").click()
      await expect(popover(page)).toBeVisible()
      // The post cards load after the popover opens; wait for them, not a delay.
      await expect(popover(page).getByText("E2E post one")).toBeVisible()
      await expect(popover(page).getByText("E2E post two")).toBeVisible()
      await expect(popover(page)).toHaveScreenshot(
        `source-${viewport.name}.png`,
        { mask: dates(page) },
      )
    })

    for (const [tabName, shot] of [
      ["Ads", "source-ads"],
      ["Website", "source-website"],
    ] as const) {
      test(`Source popover, ${tabName} tab`, async ({ page }) => {
        await openInbox(page)
        await toolbarItem(page, "Source").click()
        await expect(popover(page)).toBeVisible()
        await popover(page)
          .getByRole("tab", { name: new RegExp(`^${tabName}`) })
          .click()
        // The values load after the tab opens; wait for them, not a delay.
        await expect(popover(page).getByRole("checkbox").first()).toBeVisible()
        await expect(popover(page)).toHaveScreenshot(
          `${shot}-${viewport.name}.png`,
        )
      })
    }

    test("Source popover, Messages from comments", async ({ page }) => {
      await openInbox(page)
      await toolbarItem(page, "Source").click()
      await expect(popover(page).getByText("E2E post one")).toBeVisible()
      await popover(page)
        .getByRole("button", { name: "Messages from comments", exact: true })
        .click()
      await expect(
        popover(page).getByRole("button", { name: "Filter (exclude)" }),
      ).toBeDisabled()
      await expect(popover(page)).toHaveScreenshot(
        `source-messages-${viewport.name}.png`,
        { mask: dates(page) },
      )
    })

    test("Date popover", async ({ page }) => {
      // The calendar shows the month of the browser's clock: pin it.
      await page.clock.setFixedTime(new Date("2026-12-10T12:00:00Z"))
      await openInbox(page)
      await toolbarItem(page, "Date").click()
      await expect(popover(page)).toBeVisible()
      await popover(page).getByRole("button", { name: "Last 7 days" }).click()
      await expect(popover(page)).toHaveScreenshot(`date-${viewport.name}.png`)
    })

    test("Tags popover", async ({ page }) => {
      await openInbox(page)
      await tagsButton(page).click()
      await expect(
        page.getByRole("tablist", { name: "Filter by tags" }),
      ).toBeVisible()
      await expect(popover(page)).toHaveScreenshot(`tags-${viewport.name}.png`)
    })

    test("funnel", async ({ page }) => {
      await openInbox(page)
      await funnelButton(page).click()
      await expect(popover(page)).toBeVisible()
      await expect(popover(page)).toHaveScreenshot(
        `funnel-${viewport.name}.png`,
      )
    })

    for (const field of ["Assignee", "Orders"] as const) {
      test(`funnel with the ${field} dropdown open`, async ({ page }) => {
        await openInbox(page)
        const dropdown = await openFunnelField(page, field)
        await expect(dropdown.getByRole("checkbox").first()).toBeVisible()
        await expect(page).toHaveScreenshot(
          `funnel-${field.toLowerCase()}-${viewport.name}.png`,
        )
      })
    }

    // A review thread: the header, and for a removed review the notice that
    // replaces the composer. Written by the fixture; nothing is sent.
    const openReviewThread = async (page: Page, name: string) => {
      await openInbox(page, "?kind=review")
      await page
        .locator("[data-item-index]")
        .filter({ hasText: name })
        .first()
        .click()
      await expect(
        page.getByRole("region", { name: "Review", exact: true }),
      ).toBeVisible()
    }

    for (const [key, shot, name] of [
      ["positive", "review-header", REVIEWS.positive.reviewerName],
      [
        "commentOnly",
        "review-header-details-missing",
        REVIEWS.commentOnly.commenters[0],
      ],
      ["deleted", "review-header-deleted", REVIEWS.deleted.reviewerName],
    ] as const satisfies readonly (readonly [ReviewKey, string, string])[]) {
      test(`review thread header, ${key}`, async ({ page }) => {
        await openReviewThread(page, name)
        const header = page.getByRole("region", { name: "Review", exact: true })
        await expect(header).toHaveScreenshot(`${shot}-${viewport.name}.png`, {
          // "First seen" is the time of the first run of the fixture.
          mask: [header.locator("time")],
        })
      })
    }

    test("review thread, the composer of a removed review", async ({
      page,
    }) => {
      await openReviewThread(page, REVIEWS.deleted.reviewerName)
      const notice = page
        .getByRole("status")
        .filter({ hasText: "The reviewer removed this review." })
        .last()
      await expect(notice).toBeVisible()
      await expect(notice.locator("..")).toHaveScreenshot(
        `review-composer-deleted-${viewport.name}.png`,
      )
    })

    test("empty state", async ({ page }) => {
      // Unread and "read, not replied" cannot both hold.
      await openInbox(page, "?unread=true&replyState=readNoReply")
      const empty = page
        .getByRole("status")
        .filter({ hasText: "No conversations" })
      await expect(empty).toBeVisible()
      await expect(empty).toHaveScreenshot(`empty-${viewport.name}.png`)
    })
  })
}
