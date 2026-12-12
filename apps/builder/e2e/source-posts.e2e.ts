import { expect, test } from "@playwright/test"
import { POSTS } from "./fixtures/environment"
import { expectRows, openInbox, param, row, toolbarItem } from "./inbox"

const postCard = (caption: string) => ({ name: new RegExp(caption) })

test.describe("Source > Posts", () => {
  test("Filter lists the comment threads of the selected post", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Source").click()
    await page.getByRole("button", postCard(POSTS.one.caption)).click()
    await page.getByRole("button", { name: "Filter", exact: true }).click()

    await expect.poll(() => param(page, "kind")).toBe("comment")
    await expect.poll(() => param(page, "postIds")).not.toBeNull()
    await expect(toolbarItem(page, "Source")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["fay"],
      absent: ["gus", "eve", "ben"],
    })
  })

  test("Filter (exclude) lists the other posts' threads only", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Source").click()
    await page.getByRole("button", postCard(POSTS.one.caption)).click()
    await page.getByRole("button", { name: "Filter (exclude)" }).click()

    await expect.poll(() => param(page, "excludePostIds")).not.toBeNull()
    await expect.poll(() => param(page, "kind")).toBe("comment")
    await expectRows(page, { present: ["gus"], absent: ["fay", "eve"] })
  })

  test("the filter icon on a comment thread's post filters the list to it", async ({
    page,
  }) => {
    await openInbox(page, "?kind=comment")
    await row(page, "gus").first().click()
    await page
      .getByRole("button", { name: "Filter conversations from this post" })
      .click()

    await expect.poll(() => param(page, "postIds")).not.toBeNull()
    await expectRows(page, { present: ["gus"], absent: ["fay"] })
  })
})
