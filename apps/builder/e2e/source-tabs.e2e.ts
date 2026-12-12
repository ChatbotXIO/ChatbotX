import { expect, type Page, test } from "@playwright/test"
import { POSTS, SOURCES } from "./fixtures/environment"
import { expectRows, openInbox, param, paramAll, toolbarItem } from "./inbox"

const popover = (page: Page) => page.getByRole("dialog")

const tab = (page: Page, name: "Posts" | "Ads" | "Website") =>
  popover(page).getByRole("tab", { name: new RegExp(`^${name}`) })

const choice = (page: Page, name: string) =>
  popover(page).getByRole("button", { name, exact: true })

const apply = (page: Page) =>
  popover(page).getByRole("button", { name: "Filter", exact: true }).click()

const openSource = async (
  page: Page,
  name: "Posts" | "Ads" | "Website",
  query = "",
): Promise<void> => {
  await openInbox(page, query)
  await toolbarItem(page, "Source").click()
  await expect(popover(page)).toBeVisible()
  await tab(page, name).click()
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true")
}

const adRow = (page: Page, title: string) =>
  popover(page).getByRole("checkbox", { name: new RegExp(title) })

const valueRow = (page: Page, value: string) =>
  popover(page).getByRole("checkbox", { name: value })

const noConversations = (page: Page) =>
  page.getByRole("status").filter({ hasText: "No conversations" })

test.describe("Source > Ads", () => {
  test("Filter lists the chats of the customers who came from the ad", async ({
    page,
  }) => {
    await openSource(page, "Ads")
    await adRow(page, SOURCES.ads.one.title).click()
    // A draft until Filter: nothing is in the URL yet.
    expect(param(page, "adIds")).toBeNull()
    await apply(page)

    await expect.poll(() => param(page, "adIds")).toBe(SOURCES.ads.one.id)
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect(toolbarItem(page, "Source")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["eve"],
      absent: ["cleo", "ada", "ben", "hana"],
    })
  })

  test("an ad platform lists everyone who came from an ad of it, and the ad switch drops the ad picked", async ({
    page,
  }) => {
    await openSource(page, "Ads")
    await adRow(page, SOURCES.ads.one.title).click()
    await choice(page, "Ad platform").click()
    await popover(page).getByRole("checkbox", { name: "Meta" }).click()
    await apply(page)

    await expect.poll(() => param(page, "adProviders")).toBe("meta")
    expect(param(page, "adIds")).toBeNull()
    await expectRows(page, { present: ["eve", "cleo"], absent: ["ada", "ben"] })
  })

  test("'A or B' lists either ad, 'A and B' only who came from both", async ({
    page,
  }) => {
    await openSource(page, "Ads")
    await adRow(page, SOURCES.ads.one.title).click()
    await adRow(page, SOURCES.ads.two.title).click()
    await apply(page)
    await expectRows(page, { present: ["eve", "cleo"], absent: ["ada"] })
    expect(param(page, "adMatch")).toBeNull()

    await toolbarItem(page, "Source").click()
    await choice(page, "All of them (A and B)").click()
    await apply(page)
    await expect.poll(() => param(page, "adMatch")).toBe("all")
    await expect(noConversations(page)).toBeVisible()
  })

  test("'Originated from' lists nothing for an ad that was only touched", async ({
    page,
  }) => {
    await openSource(page, "Ads")
    await adRow(page, SOURCES.ads.one.title).click()
    await choice(page, "Originated from").click()
    await apply(page)

    await expect.poll(() => param(page, "adRelation")).toBe("origin")
    await expect(noConversations(page)).toBeVisible()
  })

  test("Clear then Filter removes the applied filter, and back and forward restore it", async ({
    page,
  }) => {
    await openSource(page, "Ads")
    await adRow(page, SOURCES.ads.one.title).click()
    await apply(page)
    await expect.poll(() => param(page, "adIds")).not.toBeNull()

    await toolbarItem(page, "Source").click()
    // The popover reopens on the tab that carries the filter, with it selected.
    await expect(tab(page, "Ads")).toHaveAttribute("aria-selected", "true")
    await expect(adRow(page, SOURCES.ads.one.title)).toBeChecked()
    await popover(page).getByRole("button", { name: "Clear" }).click()
    await apply(page)
    await expect.poll(() => param(page, "adIds")).toBeNull()
    await expect(toolbarItem(page, "Source")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await page.goBack()
    await expect.poll(() => param(page, "adIds")).toBe(SOURCES.ads.one.id)
    await page.goForward()
    await expect.poll(() => param(page, "adIds")).toBeNull()
  })

  test("applying it turns the Comments filters off, and says so first", async ({
    page,
  }) => {
    await openSource(page, "Ads", "?orderMarked=true")
    await expect(
      popover(page).getByText(
        "Filtering shows messages and turns off the Comments filters.",
      ),
    ).toBeVisible()
    await adRow(page, SOURCES.ads.one.title).click()
    await apply(page)

    await expect.poll(() => param(page, "adIds")).toBe(SOURCES.ads.one.id)
    expect(param(page, "orderMarked")).toBeNull()
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })
})

test.describe("Source > Website", () => {
  test("a page lists the customers who visited it, and the search reads the start of the address", async ({
    page,
  }) => {
    await openSource(page, "Website")
    await popover(page)
      .getByRole("textbox", { name: "Search pages" })
      .fill("shop.example.com/e2e/pr")
    await expect(valueRow(page, SOURCES.pages.home)).toHaveCount(0)
    await valueRow(page, SOURCES.pages.pricing).click()
    await apply(page)

    await expect
      .poll(() => paramAll(page, "websiteUrls"))
      .toEqual([SOURCES.pages.pricing])
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expectRows(page, { present: ["eve"], absent: ["cleo", "ada"] })
  })

  test("pages and campaign parameters are one set under one match", async ({
    page,
  }) => {
    await openSource(page, "Website")
    await valueRow(page, SOURCES.pages.home).click()
    await choice(page, "Campaign parameters").click()
    await valueRow(page, SOURCES.param).click()
    await choice(page, "All of them (A and B)").click()
    await apply(page)

    await expect.poll(() => param(page, "websiteMatch")).toBe("all")
    expect(paramAll(page, "websiteUrls")).toEqual([SOURCES.pages.home])
    expect(paramAll(page, "websiteParams")).toEqual([SOURCES.param])
    // Only eve visited the home page and arrived with the parameter.
    await expectRows(page, { present: ["eve"], absent: ["cleo"] })
  })

  test("'A or B' over two pages lists whoever visited either", async ({
    page,
  }) => {
    await openSource(page, "Website")
    await valueRow(page, SOURCES.pages.pricing).click()
    await valueRow(page, SOURCES.pages.home).click()
    await apply(page)
    await expectRows(page, { present: ["eve", "cleo"], absent: ["ada"] })
  })

  test("a selected value stays removable from the chips", async ({ page }) => {
    await openSource(page, "Website")
    await valueRow(page, SOURCES.pages.pricing).click()
    const chips = popover(page).getByRole("list", { name: "Selected values" })
    await expect(chips).toContainText(SOURCES.pages.pricing)

    await chips.getByRole("button", { name: /^Remove/ }).click()
    await expect(chips).toHaveCount(0)
  })

  test("'Originated from' lists nothing for a page that was only visited", async ({
    page,
  }) => {
    await openSource(page, "Website")
    await valueRow(page, SOURCES.pages.pricing).click()
    await choice(page, "Originated from").click()
    await apply(page)

    await expect.poll(() => param(page, "websiteRelation")).toBe("origin")
    await expect(noConversations(page)).toBeVisible()
  })
})

test.describe("Source > Posts > Messages from comments", () => {
  test("lists the chats of the customers who got a private reply from the post", async ({
    page,
  }) => {
    await openSource(page, "Posts")
    await choice(page, "Messages from comments").click()
    await expect(
      popover(page).getByRole("button", { name: "Filter (exclude)" }),
    ).toBeDisabled()
    await popover(page)
      .getByRole("button", { name: new RegExp(POSTS.one.caption) })
      .click()
    await apply(page)

    await expect
      .poll(() => param(page, "postSourceMode"))
      .toBe("privateReplyDm")
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect.poll(() => param(page, "postIds")).not.toBeNull()
    await expectRows(page, { present: ["ada"], absent: ["fay", "gus", "eve"] })
    // The mode survives a reopen, with the post still selected.
    await toolbarItem(page, "Source").click()
    await expect(
      popover(page).getByRole("button", {
        name: "Messages from comments",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true")
  })

  test("a post nobody was privately answered from lists nothing", async ({
    page,
  }) => {
    await openSource(page, "Posts")
    await choice(page, "Messages from comments").click()
    await popover(page)
      .getByRole("button", { name: new RegExp(POSTS.two.caption) })
      .click()
    await apply(page)

    await expect(noConversations(page)).toBeVisible()
  })

  test("Comments mode on a filter of chats turns the chat filters off", async ({
    page,
  }) => {
    await openSource(page, "Posts", `?adIds=${SOURCES.ads.one.id}`)
    await popover(page)
      .getByRole("button", { name: new RegExp(POSTS.one.caption) })
      .click()
    await apply(page)

    await expect.poll(() => param(page, "kind")).toBe("comment")
    expect(param(page, "adIds")).toBeNull()
    await expectRows(page, { present: ["fay"], absent: ["eve"] })
  })
})

test.describe("Source popover", () => {
  test("a shared link with ads next to a Comments option opens as the Comments list", async ({
    page,
  }) => {
    await openInbox(page, `?orderMarked=true&adIds=${SOURCES.ads.one.id}`)

    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(toolbarItem(page, "Source")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expectRows(page, { present: ["fay"], absent: ["gus", "eve"] })
  })

  test("the tabs follow the arrow keys, the Escape key closes and returns to the icon", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Source").focus()
    await page.keyboard.press("Enter")
    await expect(popover(page)).toBeVisible()

    await tab(page, "Posts").focus()
    await page.keyboard.press("ArrowRight")
    await expect(tab(page, "Ads")).toBeFocused()
    await expect(tab(page, "Ads")).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("End")
    await expect(tab(page, "Website")).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await expect(tab(page, "Posts")).toBeFocused()

    await page.keyboard.press("Escape")
    await expect(popover(page)).toBeHidden()
    await expect(toolbarItem(page, "Source")).toBeFocused()
  })

  test("each tab shows how many values it holds", async ({ page }) => {
    await openInbox(
      page,
      `?adIds=${SOURCES.ads.one.id},${SOURCES.ads.two.id}&websiteUrls=${SOURCES.pages.home}`,
    )
    await toolbarItem(page, "Source").click()

    await expect(tab(page, "Ads")).toContainText("2")
    await expect(tab(page, "Website")).toContainText("1")
    // It opens on the first tab that carries a filter.
    await expect(tab(page, "Ads")).toHaveAttribute("aria-selected", "true")
  })
})
