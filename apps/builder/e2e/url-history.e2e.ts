import { expect, type Page, test } from "@playwright/test"
import { TAGS } from "./fixtures/environment"
import {
  expectRows,
  expectUniqueRows,
  funnelButton,
  handledByButton,
  openFunnel,
  openFunnelField,
  openInbox,
  openToolbarMenu,
  param,
  pickHandledBy,
  searchBox,
  tagsButton,
  toolbarItem,
} from "./inbox"

test.describe("filters in the URL", () => {
  test("back and forward restore the filters", async ({ page }) => {
    await openInbox(page)
    await toolbarItem(page, "Unread").click()
    await expect(page).toHaveURL(/unread=true/)
    await toolbarItem(page, "Messages").click()
    await expect.poll(() => param(page, "kind")).toBe("direct")

    await page.goBack()
    await expect.poll(() => param(page, "kind")).toBeNull()
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expect(toolbarItem(page, "Unread")).toHaveAttribute(
      "aria-pressed",
      "true",
    )

    await page.goBack()
    await expect(page).not.toHaveURL(/unread=/)
    await expectRows(page, { present: ["cleo", "ben"] })

    await page.goForward()
    await expect(page).toHaveURL(/unread=true/)
    await expectRows(page, { present: ["eve"], absent: ["cleo", "ben"] })
  })

  test("back and forward restore the Messages option and keep the Messages kind", async ({
    page,
  }) => {
    await openInbox(page)
    await openToolbarMenu(page, "Messages")
    await page.getByRole("menuitemradio", { name: "AI handed over" }).click()
    await expect.poll(() => param(page, "providerAiState")).toBe("handedOver")
    await openToolbarMenu(page, "Messages")
    await page.getByRole("menuitemradio", { name: "All", exact: true }).click()
    await expect.poll(() => param(page, "providerAiState")).toBeNull()
    expect(param(page, "kind")).toBe("direct")

    await page.goBack()
    await expect.poll(() => param(page, "providerAiState")).toBe("handedOver")
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: AI handed over",
    )

    // The list is the one for the restored state.
    await expectUniqueRows(page, ["aiBack"])
    await expectRows(page, { present: ["aiBack"], absent: ["aiOn", "eve"] })

    await page.goForward()
    await expect.poll(() => param(page, "providerAiState")).toBeNull()
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: All",
    )
    await expectRows(page, { present: ["ada", "eve"] })

    await page.goBack()
    await page.goBack()
    await expect.poll(() => param(page, "kind")).toBeNull()
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })

  test("back and forward restore Handled by", async ({ page }) => {
    await openInbox(page)
    await pickHandledBy(page, "Human")
    await expect.poll(() => param(page, "botCategory")).toBe("human")
    await pickHandledBy(page, "Bot")
    await expect.poll(() => param(page, "botCategory")).toBe("bot")

    await page.goBack()
    await expect.poll(() => param(page, "botCategory")).toBe("human")
    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )
    await expectRows(page, { present: ["ada", "cleo"], absent: ["eve"] })

    await page.goForward()
    await expect(handledByButton(page)).toHaveAccessibleName("Handled by: Bot")

    await page.goBack()
    await page.goBack()
    await expect.poll(() => param(page, "botCategory")).toBeNull()
    await expect(handledByButton(page)).toHaveAccessibleName("Handled by: All")
  })

  test("back and forward restore the Tags icon, its count and the list", async ({
    page,
  }) => {
    await openInbox(page)
    await tagsButton(page).click()
    await page.getByRole("checkbox", { name: TAGS.alpha }).click()
    await expect.poll(() => param(page, "tagIds")).not.toBeNull()
    await expect(tagsButton(page)).toHaveAccessibleName("Filter by tags (1)")
    await expectRows(page, { present: ["ada", "ben"], absent: ["eve", "cleo"] })
    await page.keyboard.press("Escape")

    await page.goBack()
    await expect.poll(() => param(page, "tagIds")).toBeNull()
    await expect(tagsButton(page)).toHaveAccessibleName("Filter by tags")
    await expect(tagsButton(page)).toHaveAttribute("aria-pressed", "false")
    await expectRows(page, { present: ["eve", "cleo"] })

    await page.goForward()
    await expect.poll(() => param(page, "tagIds")).not.toBeNull()
    await expect(tagsButton(page)).toHaveAccessibleName("Filter by tags (1)")
    await expectRows(page, { present: ["ada", "ben"], absent: ["eve", "cleo"] })
  })

  test("back and forward restore the funnel's Assignee, its badge and the list", async ({
    page,
  }) => {
    await openInbox(page)
    await openFunnelField(page, "Assignee")
    await page.getByRole("checkbox", { name: "Unassigned" }).click()
    await expect.poll(() => param(page, "assignedIds")).toBe("unassigned")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")
    await expectRows(page, { present: ["eve", "cleo"], absent: ["ada", "ben"] })
    await page.keyboard.press("Escape")

    await page.goBack()
    await expect.poll(() => param(page, "assignedIds")).toBeNull()
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
    await expectRows(page, { present: ["ada", "ben"] })

    await page.goForward()
    await expect.poll(() => param(page, "assignedIds")).toBe("unassigned")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")
    await expectRows(page, { present: ["eve", "cleo"], absent: ["ada", "ben"] })
  })

  test("back and forward restore the funnel's Orders, its badge and the list", async ({
    page,
  }) => {
    await openInbox(page)
    await openFunnelField(page, "Orders")
    await page.getByRole("radio", { name: "Has an order" }).click()
    await expect.poll(() => param(page, "hasOrder")).toBe("true")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")
    await expectRows(page, { present: ["dan"], absent: ["eve", "ada"] })
    await page.keyboard.press("Escape")

    await page.goBack()
    await expect.poll(() => param(page, "hasOrder")).toBeNull()
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
    await expectRows(page, { present: ["eve", "ada"] })

    await page.goForward()
    await expect.poll(() => param(page, "hasOrder")).toBe("true")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")
    await expectRows(page, { present: ["dan"], absent: ["eve", "ada"] })
  })

  // The search text, the channel, the statuses and the contact conditions are
  // form state, not URL state (docs/inbox-filters.md): back and forward do not
  // change them, whatever the URL does.
  test("back does not change the search text, which is form state", async ({
    page,
  }) => {
    await openInbox(page)
    await searchBox(page).fill("Eve")
    // The search text is visible on its own: the funnel's count does not include it.
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
    await toolbarItem(page, "Unread").click()
    await expect(page).toHaveURL(/unread=/)

    await page.goBack()

    await expect(page).not.toHaveURL(/unread=/)
    await expect(searchBox(page)).toHaveValue("Eve")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
  })

  // The list requests the page sends, the way the toolbar and the funnel
  // build them together: URL state (AI state, Handled by) and form state (Status).
  const LIST_REQUEST_PATH =
    "/rpc/conversationsAPI/listConversationsByPOSTAuthenticatedAPI"
  type SentFilters = {
    providerAiState?: string
    botCategory?: string
    keyword?: string
    tags?: string[]
  }
  const recordListRequests = (page: Page): SentFilters[] => {
    const sent: SentFilters[] = []
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes(LIST_REQUEST_PATH)
      ) {
        const body = request.postDataJSON() as { json?: SentFilters }
        if (body.json) {
          sent.push(body.json)
        }
      }
    })
    return sent
  }

  test("Status, then an AI option and Handled by, back and forward: Status stays, both controls apply together", async ({
    page,
  }) => {
    await openInbox(page)
    const sent = recordListRequests(page)
    const lastRequest = () => sent.at(-1)

    // Status is form state too: it must survive every step below.
    const panel = await openFunnel(page)
    await panel.getByRole("combobox", { name: /^Multi-select/ }).click()
    await page.getByRole("option", { name: /^Follow up/ }).click()
    // The open list covers the fields below it (its group intercepts clicks): close it with its own "Close" option.
    await page.getByRole("option", { name: "Close", exact: true }).click()
    await expect(
      page.getByRole("listbox", { name: "Available options" }),
    ).toBeHidden()
    await expect.poll(() => lastRequest()?.tags).toEqual(["followUp"])
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")
    await page.keyboard.press("Escape")
    // An AI option: the request has the state and the status.
    await openToolbarMenu(page, "Messages")
    await page.getByRole("menuitemradio", { name: "AI handed over" }).click()
    await expect.poll(() => lastRequest()?.providerAiState).toBe("handedOver")
    expect(lastRequest()?.botCategory).toBeUndefined()
    expect(lastRequest()?.tags).toEqual(["followUp"])
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")

    // Back: the state goes, the form does not (it still shows Follow up).
    await page.goBack()
    await expect.poll(() => param(page, "providerAiState")).toBeNull()
    await expect.poll(() => lastRequest()?.providerAiState).toBeUndefined()
    expect(lastRequest()?.botCategory).toBeUndefined()
    expect(lastRequest()?.tags).toEqual(["followUp"])
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (1)")

    // Forward: the state is back, still without a category.
    await page.goForward()
    await expect.poll(() => param(page, "providerAiState")).toBe("handedOver")
    await expect.poll(() => lastRequest()?.providerAiState).toBe("handedOver")
    expect(lastRequest()?.botCategory).toBeUndefined()
    expect(lastRequest()?.tags).toEqual(["followUp"])
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: AI handed over",
    )

    // Handled by is independent of the AI option: the request carries both.
    await pickHandledBy(page, "Human")
    await expect.poll(() => lastRequest()?.botCategory).toBe("human")
    expect(lastRequest()?.providerAiState).toBe("handedOver")
    expect(lastRequest()?.tags).toEqual(["followUp"])
  })

  test("a link with botCategory=human opens on Human, and back / forward keep working", async ({
    page,
  }) => {
    await openInbox(page, "?botCategory=human")
    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )

    await pickHandledBy(page, "All")
    await expect.poll(() => param(page, "botCategory")).toBeNull()

    await page.goBack()
    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )
    await page.goForward()
    await expect(handledByButton(page)).toHaveAccessibleName("Handled by: All")
  })

  test("a link with tags, an assignee and an order filter reproduces the Tags icon and the funnel", async ({
    page,
  }) => {
    await openInbox(
      page,
      "?tagIds=1&excludeTagIds=2&assignedIds=unassigned&hasOrder=false",
    )

    await expect(tagsButton(page)).toHaveAccessibleName("Filter by tags (2)")
    await expect(funnelButton(page)).toHaveAccessibleName("Filters (2)")
  })

  test("a shared link reproduces the list", async ({ page }) => {
    await openInbox(page, "?kind=direct&replyState=unreplied")

    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(toolbarItem(page, "Unreplied")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["eve", "ada", "cleo"],
      absent: ["ben", "dan"],
    })
  })

  test("a hand-edited value the list would reject is dropped", async ({
    page,
  }) => {
    await openInbox(page, "?kind=nonsense&replyState=unreplied")

    await expect(toolbarItem(page, "Unreplied")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    await expectRows(page, { present: ["eve"], absent: ["ben"] })
  })

  test("an id that no longer exists offers Clear filters", async ({ page }) => {
    await openInbox(page, "?tagIds=999999999999999")

    await page.getByRole("button", { name: "Clear filters" }).click()

    await expect(page).not.toHaveURL(/tagIds=/)
    await expectRows(page, { present: ["eve", "ben"] })
  })
})
