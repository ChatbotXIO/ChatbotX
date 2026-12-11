import { expect, test } from "@playwright/test"
import { TAGS } from "./fixtures/environment"
import {
  expectRows,
  openFunnelField,
  openInbox,
  param,
  tagsButton,
} from "./inbox"

test.describe("Tags, Assignee and Orders", () => {
  test("tags: include with all or any, exclude and no tags", async ({
    page,
  }) => {
    await openInbox(page)
    await tagsButton(page).click()

    await page.getByRole("checkbox", { name: TAGS.alpha }).click()
    await expect.poll(() => param(page, "tagIds")).not.toBeNull()
    await expectRows(page, {
      present: ["ada", "ben"],
      absent: ["eve", "cleo", "dan"],
    })

    // Default match is "all": alpha and beta leaves only ada.
    await page.getByRole("checkbox", { name: TAGS.beta }).click()
    await expectRows(page, { present: ["ada"], absent: ["ben", "dan"] })

    await page.getByRole("tab", { name: "Tag condition" }).click()
    await page.getByRole("radio", { name: /has at least one/ }).click()
    await expect.poll(() => param(page, "tagMatch")).toBe("any")
    await expectRows(page, {
      present: ["ada", "ben", "dan"],
      absent: ["eve", "cleo"],
    })
  })

  test("tags: exclude and no tags", async ({ page }) => {
    await openInbox(page)
    await tagsButton(page).click()

    await page.getByRole("tab", { name: "Excludes tags" }).click()
    await page.getByRole("checkbox", { name: TAGS.beta }).click()
    await expect.poll(() => param(page, "excludeTagIds")).not.toBeNull()
    await expectRows(page, {
      present: ["eve", "ben", "cleo"],
      absent: ["ada", "dan"],
    })

    await page.getByRole("tab", { name: "Has tags" }).click()
    await page.getByRole("checkbox", { name: "No tags" }).click()
    await expect.poll(() => param(page, "untagged")).toBe("true")
    await expectRows(page, {
      present: ["eve", "cleo"],
      absent: ["ada", "ben", "dan"],
    })
  })

  test("orders: has an order or none", async ({ page }) => {
    await openInbox(page)
    await openFunnelField(page, "Orders")

    await page.getByRole("radio", { name: "Has an order" }).click()
    await expect.poll(() => param(page, "hasOrder")).toBe("true")
    await expectRows(page, { present: ["dan"], absent: ["eve", "ada", "ben"] })

    await page.getByRole("radio", { name: "No order" }).click()
    await expect.poll(() => param(page, "hasOrder")).toBe("false")
    await expectRows(page, { present: ["eve", "ada"], absent: ["dan"] })
  })

  test("orders: status include and exclude", async ({ page }) => {
    // Dan's order is "Not processed" (pending) and no other contact has one.
    await openInbox(page)
    await openFunnelField(page, "Orders")
    const statusIs = page.getByRole("group", {
      name: "Order status is",
      exact: true,
    })
    const statusIsNot = page.getByRole("group", {
      name: "Order status is not",
      exact: true,
    })

    await statusIs.getByRole("checkbox", { name: "Not processed" }).click()
    await expectRows(page, { present: ["dan"], absent: ["eve", "ada", "ben"] })

    // A status nobody has matches no conversation: an empty list.
    await statusIs.getByRole("checkbox", { name: "Not processed" }).click()
    await statusIs.getByRole("checkbox", { name: "Shipped" }).click()
    await expect(
      page.getByRole("status").filter({ hasText: "No conversations" }),
    ).toBeVisible()
    await expectRows(page, { present: [], absent: ["dan", "eve", "ada"] })

    // Used alone, an exclusion still lists the conversations with no order.
    await statusIs.getByRole("checkbox", { name: "Shipped" }).click()
    await statusIsNot.getByRole("checkbox", { name: "Not processed" }).click()
    await expectRows(page, {
      present: ["eve", "ada", "ben"],
      absent: ["dan"],
    })
  })

  test("assignee: a member or unassigned", async ({ page }) => {
    await openInbox(page)
    await openFunnelField(page, "Assignee")

    await page.getByRole("checkbox", { name: "E2E Inbox Owner" }).click()
    await expect.poll(() => param(page, "assignedIds")).toMatch(/^u_/)
    await expectRows(page, {
      present: ["ada", "ben"],
      absent: ["eve", "cleo", "dan"],
    })

    await page.getByRole("checkbox", { name: "E2E Inbox Owner" }).click()
    await page.getByRole("checkbox", { name: "Unassigned" }).click()
    await expect.poll(() => param(page, "assignedIds")).toBe("unassigned")
    await expectRows(page, {
      present: ["eve", "cleo", "dan"],
      absent: ["ada", "ben"],
    })
  })

  test("the Tags icon counts only tags; the funnel counts the assignee and orders", async ({
    page,
  }) => {
    await openInbox(page)
    await openFunnelField(page, "Assignee")
    await page.getByRole("checkbox", { name: "Unassigned" }).click()
    await expect.poll(() => param(page, "assignedIds")).toBe("unassigned")
    // Escape closes the Assignee dropdown first, then the funnel.
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")

    // The assignee is the funnel's condition, not the Tags icon's.
    await expect(tagsButton(page)).toHaveAttribute("aria-pressed", "false")
    await expect(
      page.getByRole("button", { name: "Filters (1)" }),
    ).toBeVisible()

    await tagsButton(page).click()
    await page.getByRole("checkbox", { name: TAGS.alpha }).click()
    await expect(tagsButton(page)).toHaveAccessibleName("Filter by tags (1)")
  })
})
