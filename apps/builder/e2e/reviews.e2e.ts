import AxeBuilder from "@axe-core/playwright"
import { expect, type Locator, type Page, test } from "@playwright/test"
import { REVIEWS, type ReviewKey } from "./fixtures/environment"
import {
  FULL_LIST_VIEWPORT,
  openInbox,
  openToolbarMenu,
  param,
  toolbarItem,
} from "./inbox"

// Review threads are written by `ensureReviewThreads` through the business
// services: no integration job is enqueued, so nothing here can reach Meta.
// The specs prove the UI and the requests it makes. They never press Send, and
// they never click Like or Hide (neither asks for a confirmation and both
// enqueue a channel job at once; the component tests cover their callbacks
// with mocked actions). Only Delete's confirmation dialog is opened, and it is
// cancelled.

const PAGE_NAME = "E2E Pages"
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]

const reviewerOf = (key: ReviewKey): string => REVIEWS[key].reviewerName

/** The conversation rows of the list: the list is virtualised, so each is found by its position marker. */
const listRow = (page: Page, name: string): Locator =>
  page.locator("[data-item-index]").filter({ hasText: name })

const option = (page: Page, name: string): Locator =>
  page.getByRole("menuitemradio", { name, exact: true })

/** Picks an option of the Reviews submenu with the keyboard (a mouse click on the icon applies the default). */
const pick = async (page: Page, name: string): Promise<void> => {
  await openToolbarMenu(page, "Reviews")
  await option(page, name).click()
}

const reviewHeader = (page: Page): Locator =>
  page.getByRole("region", { name: "Review", exact: true })

const composerBox = (page: Page): Locator =>
  page.getByRole("textbox", { name: "Type a message" })

/** Opens a review thread from the review list, the way a person does, and waits for its header. */
const openThread = async (page: Page, name: string): Promise<void> => {
  await openInbox(page, "?kind=review")
  await listRow(page, name).first().click()
  await expect(reviewHeader(page)).toBeVisible()
}

/** The bubble of a message, found by its text. The conversation list is virtualised the same way, so a bubble is the item that holds the comment's own `<pre>`. */
const bubble = (page: Page, text: string): Locator =>
  page
    .locator("[data-item-index]")
    .filter({ has: page.locator("pre") })
    .filter({ hasText: text })

test.describe("Reviews item", () => {
  test("the item and its options change the list and the URL", async ({
    page,
  }) => {
    await page.setViewportSize(FULL_LIST_VIEWPORT)
    await openInbox(page)

    await toolbarItem(page, "Reviews").click()
    await expect.poll(() => param(page, "kind")).toBe("review")
    await expect.poll(() => param(page, "recommendation")).toBeNull()
    await expect(toolbarItem(page, "Reviews: All")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    for (const key of ["positive", "negative", "unknown"] as const) {
      await expect(listRow(page, reviewerOf(key)).first()).toBeVisible()
    }

    await pick(page, "Recommends")
    await expect.poll(() => param(page, "recommendation")).toBe("positive")
    expect(param(page, "kind")).toBe("review")
    await expect(listRow(page, reviewerOf("positive")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("negative"))).toHaveCount(0)
    await expect(listRow(page, reviewerOf("unknown"))).toHaveCount(0)
    await expect(toolbarItem(page, "Reviews: Recommends")).toBeVisible()

    await pick(page, "Doesn't recommend")
    await expect.poll(() => param(page, "recommendation")).toBe("negative")
    await expect(listRow(page, reviewerOf("negative")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("positive"))).toHaveCount(0)

    await pick(page, "All")
    await expect.poll(() => param(page, "recommendation")).toBeNull()
    expect(param(page, "kind")).toBe("review")
    await expect(listRow(page, reviewerOf("positive")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("negative")).first()).toBeVisible()
  })

  test("picking the option that is on turns Reviews off", async ({ page }) => {
    await openInbox(page, "?kind=review&recommendation=negative")
    await expect(toolbarItem(page, "Reviews: Doesn't recommend")).toBeVisible()

    await pick(page, "Doesn't recommend")

    await expect.poll(() => param(page, "kind")).toBeNull()
    await expect.poll(() => param(page, "recommendation")).toBeNull()
    await expect(toolbarItem(page, "Reviews")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })

  test("Reviews, Comments and Messages exclude each other, and an AI option leaves the review kind", async ({
    page,
  }) => {
    await openInbox(page, "?kind=review&recommendation=positive")

    await toolbarItem(page, "Comments").click()
    await expect.poll(() => param(page, "kind")).toBe("comment")
    await expect.poll(() => param(page, "recommendation")).toBeNull()
    await expect(toolbarItem(page, "Reviews")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await toolbarItem(page, "Reviews").click()
    await expect.poll(() => param(page, "kind")).toBe("review")

    await toolbarItem(page, "Messages").click()
    await expect.poll(() => param(page, "kind")).toBe("direct")

    await toolbarItem(page, "Reviews").click()
    await expect.poll(() => param(page, "kind")).toBe("review")

    // An AI option is a Messages filter: it replaces the review kind.
    await openToolbarMenu(page, "Messages")
    await page.getByRole("menuitemradio", { name: "AI handed over" }).click()
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect.poll(() => param(page, "providerAiState")).toBe("handedOver")
    await expect(toolbarItem(page, "Reviews")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })

  test("back and forward restore the option", async ({ page }) => {
    await openInbox(page)
    await pick(page, "Recommends")
    await expect.poll(() => param(page, "recommendation")).toBe("positive")

    await page.goBack()
    await expect.poll(() => param(page, "recommendation")).toBeNull()
    await expect(toolbarItem(page, "Reviews")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await page.goForward()
    await expect.poll(() => param(page, "recommendation")).toBe("positive")
    await expect(listRow(page, reviewerOf("positive")).first()).toBeVisible()
  })

  test("a link with only a recommendation opens the review list, and Unreplied narrows it", async ({
    page,
  }) => {
    await page.setViewportSize(FULL_LIST_VIEWPORT)
    await openInbox(page, "?recommendation=negative")
    await expect(
      toolbarItem(page, "Reviews: Doesn't recommend"),
    ).toHaveAttribute("aria-pressed", "true")
    await expect(listRow(page, reviewerOf("negative")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("positive"))).toHaveCount(0)

    // The negative review was answered; the positive and unknown ones were not.
    await openInbox(page, "?kind=review&replyState=unreplied")
    await expect(listRow(page, reviewerOf("positive")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("unknown")).first()).toBeVisible()
    await expect(listRow(page, reviewerOf("negative"))).toHaveCount(0)
  })

  test("the rows say what the review recommends, and a removed review says so", async ({
    page,
  }) => {
    await page.setViewportSize(FULL_LIST_VIEWPORT)
    await openInbox(page, "?kind=review")

    await expect(
      listRow(page, reviewerOf("positive")).first().getByText("Recommends", {
        exact: true,
      }),
    ).toBeVisible()
    await expect(
      listRow(page, reviewerOf("negative"))
        .first()
        .getByText("Doesn't recommend", { exact: true }),
    ).toBeVisible()
    // No recommendation was received: nothing is said.
    const unknown = listRow(page, reviewerOf("unknown")).first()
    await expect(unknown).toBeVisible()
    await expect(unknown.getByText("Recommends")).toHaveCount(0)
    await expect(unknown.getByText("Doesn't recommend")).toHaveCount(0)
    await expect(
      listRow(page, reviewerOf("deleted"))
        .first()
        .getByText("Review deleted", { exact: true }),
    ).toBeVisible()
  })

  test("an empty review list says where reviews come from, never that there are none", async ({
    page,
  }) => {
    // An unread thread cannot also be "read, not replied".
    await openInbox(page, "?kind=review&unread=true&replyState=readNoReply")

    const empty = page.getByRole("status").filter({
      hasText: "Reviews appear here when Facebook reports a new review",
    })
    await expect(empty).toBeVisible()
    await expect(empty).toContainText(
      "Reviews written before this was turned on are not imported.",
    )
    await expect(page.getByText("No conversations")).toHaveCount(0)
  })

  test("the keyboard opens the submenu, moves through the options and applies one", async ({
    page,
  }) => {
    await openInbox(page)
    const reviews = toolbarItem(page, "Reviews")

    await reviews.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("menuitemradio")).toHaveText([
      "All",
      "Recommends",
      "Doesn't recommend",
    ])
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toBeHidden()
    await expect(reviews).toBeFocused()

    await page.keyboard.press("Enter")
    await expect(option(page, "All")).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(option(page, "Recommends")).toBeFocused()
    await page.keyboard.press("Enter")
    await expect.poll(() => param(page, "recommendation")).toBe("positive")
    await expect(toolbarItem(page, "Reviews: Recommends")).toBeFocused()
  })
})

test.describe("review header", () => {
  test("a positive review shows who recommends which Page, its stars, its text and when it was written", async ({
    page,
  }) => {
    await openThread(page, reviewerOf("positive"))
    const header = reviewHeader(page)

    await expect(header).toContainText(
      `${reviewerOf("positive")} recommends ${PAGE_NAME}`,
    )
    await expect(header).toContainText(REVIEWS.positive.text)
    await expect(
      header.getByRole("img", { name: "5 out of 5 stars" }),
    ).toBeVisible()
    await expect(header).toContainText(/Reviewed 10\/01\/2026/)
    await expect(header.getByRole("status")).toHaveCount(0)
  })

  test("a negative review says it does not recommend", async ({ page }) => {
    await openThread(page, reviewerOf("negative"))
    await expect(reviewHeader(page)).toContainText(
      `${reviewerOf("negative")} doesn't recommend ${PAGE_NAME}`,
    )
  })

  test("a review with no recommendation has no verdict line", async ({
    page,
  }) => {
    await openThread(page, reviewerOf("unknown"))
    const header = reviewHeader(page)

    await expect(header).toContainText(REVIEWS.unknown.text)
    await expect(header).not.toContainText("recommends")
  })

  test("the thread of someone who commented under a review shows the same review", async ({
    page,
  }) => {
    await openThread(page, REVIEWS.positive.commenters[0])
    await expect(reviewHeader(page)).toContainText(
      `${reviewerOf("positive")} recommends ${PAGE_NAME}`,
    )
  })

  test("a review known only through a comment says its details are not received and when it was first seen", async ({
    page,
  }) => {
    await openThread(page, REVIEWS.commentOnly.commenters[0])
    const header = reviewHeader(page)

    await expect(
      header.getByRole("status").filter({
        hasText: "Review details not received yet",
      }),
    ).toBeVisible()
    await expect(header).toContainText("First seen")
    await expect(header).not.toContainText("Reviewed")
  })

  test("a review the reviewer removed says so", async ({ page }) => {
    await openThread(page, reviewerOf("deleted"))

    await expect(
      reviewHeader(page)
        .getByRole("status")
        .filter({
          hasText: /^The reviewer removed this review\.$/,
        }),
    ).toBeVisible()
  })

  test("the header has no accessibility violations", async ({ page }) => {
    await openThread(page, reviewerOf("deleted"))
    await expect(reviewHeader(page)).toBeVisible()

    const result = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .include('section[aria-label="Review"]')
      .analyze()

    expect(
      result.violations.map((violation) => ({
        id: violation.id,
        targets: violation.nodes.map((node) => node.target.join(" ")),
      })),
    ).toEqual([])
  })
})

test.describe("review messages", () => {
  test("the review message offers Reply only", async ({ page }) => {
    await openThread(page, reviewerOf("positive"))
    const root = bubble(page, REVIEWS.positive.text)
    await expect(root).toBeVisible()
    await root.hover()

    await expect(root.getByRole("button", { name: "Reply" })).toBeVisible()
    await expect(
      root.getByRole("button", { name: "Change like state" }),
    ).toHaveCount(0)
    await expect(
      root.getByRole("button", { name: "More options" }),
    ).toHaveCount(0)
    await expect(
      root.getByRole("button", { name: "Private reply" }),
    ).toHaveCount(0)
    await expect(root).toContainText(
      `${reviewerOf("positive")} recommends ${PAGE_NAME}`,
    )
  })

  test("a customer's comment under a review offers Reply, Like, Hide and Delete, and no private reply; nothing is clicked but Delete's dialog", async ({
    page,
  }) => {
    await openThread(page, REVIEWS.positive.commenters[0])
    const comment = bubble(page, "E2E comment 1 under the positive review")
    await expect(comment).toBeVisible()
    await comment.hover()

    await expect(comment.getByRole("button", { name: "Reply" })).toBeVisible()
    await expect(
      comment.getByRole("button", { name: "Change like state" }),
    ).toBeVisible()
    await expect(
      comment.getByRole("button", { name: "Private reply" }),
    ).toHaveCount(0)

    // Inspected only: Hide takes effect the moment it is pressed.
    await comment.getByRole("button", { name: "More options" }).click()
    await expect(
      page.getByRole("button", { name: "Change hide state" }),
    ).toBeEnabled()
    await page.getByRole("button", { name: "Delete", exact: true }).click()

    const dialog = page.getByRole("alertdialog")
    await expect(dialog).toContainText("Delete comment")
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect(dialog).toBeHidden()
    await expect(comment).toBeVisible()
  })

  test("our own reply offers Edit and Delete, and no Like or Hide", async ({
    page,
  }) => {
    await openThread(page, reviewerOf("negative"))
    const reply = bubble(page, "E2E reply")
    await expect(reply).toBeVisible()
    await reply.hover()

    await expect(
      reply.getByRole("button", { name: "Change like state" }),
    ).toHaveCount(0)
    await reply.getByRole("button", { name: "More options" }).click()
    await expect(
      page.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: "Delete", exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole("button", { name: "Change hide state" }),
    ).toHaveCount(0)
    await page.keyboard.press("Escape")
  })
})

test.describe("review composer", () => {
  test("replies to the review message by default, with none of the direct-chat tools", async ({
    page,
  }) => {
    await openThread(page, reviewerOf("positive"))

    await expect(composerBox(page)).toBeVisible()
    // The newest customer message is the review itself: the reply goes to it.
    const clearReply = page.getByRole("button", { name: "Clear reply" })
    await expect(clearReply).toBeVisible()
    await expect(
      clearReply.locator("xpath=preceding-sibling::span"),
    ).toContainText(REVIEWS.positive.text)

    // A flow, a product, a post, a booking link and saved replies have no
    // place in a review thread (these buttons carry no name: found by icon),
    // and a private reply is never offered.
    const tools = page.locator(".message-toolbar")
    await expect(tools.locator("svg.lucide-workflow")).toHaveCount(0)
    await expect(tools.locator("svg.lucide-message-square-more")).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Private reply" }),
    ).toHaveCount(0)
    await expect(tools.locator("svg.lucide-smile")).toHaveCount(1)

    // Typing enables Send; it is never pressed (it would enqueue a delivery).
    const send = page.getByRole("button", { name: "Send message" })
    await expect(send).toBeDisabled()
    await composerBox(page).fill("draft that is never sent")
    await expect(send).toBeEnabled()
    await composerBox(page).fill("")
  })

  test("the target follows Reply and Clear reply", async ({ page }) => {
    await openThread(page, REVIEWS.positive.commenters[0])
    const comment = bubble(page, "E2E comment 1 under the positive review")
    const target = page.getByRole("button", { name: "Clear reply" })
    await expect(target).toBeVisible()

    await target.click()
    await expect(target).toHaveCount(0)

    await comment.hover()
    await comment.getByRole("button", { name: "Reply" }).click()
    await expect(target).toBeVisible()
    await expect(target.locator("xpath=preceding-sibling::span")).toContainText(
      "E2E comment 1 under the positive review",
    )
  })

  test("a removed review replaces the composer with a status notice", async ({
    page,
  }) => {
    await openThread(page, reviewerOf("deleted"))

    // The header says the review was removed; the composer says what that means for the reply box.
    await expect(
      page.getByRole("status").filter({
        hasText: /^The reviewer removed this review\.$/,
      }),
    ).toHaveCount(1)
    await expect(
      page.getByRole("status").filter({
        hasText: "Replies are closed because the reviewer removed this review.",
      }),
    ).toHaveCount(1)
    await expect(composerBox(page)).toHaveCount(0)
    await expect(
      page.getByRole("button", { name: "Send message" }),
    ).toHaveCount(0)
  })
})
