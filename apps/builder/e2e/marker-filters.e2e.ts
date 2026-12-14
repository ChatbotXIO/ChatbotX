import { expect, type Page, test } from "@playwright/test"
import {
  expectRows,
  expectUniqueRows,
  funnelButton,
  handledByButton,
  openInbox,
  openToolbarMenu,
  param,
  pickHandledBy,
  row,
  toolbar,
  toolbarItem,
} from "./inbox"

const option = (page: Page, name: string) =>
  page.getByRole("menuitemradio", { name, exact: true })

/** Picks `option` of the submenu `item` with the keyboard (a mouse click on the icon applies the default instead). */
const pick = async (page: Page, item: string, name: string): Promise<void> => {
  await openToolbarMenu(page, item)
  await option(page, name).click()
}

// The negative side of "Not yet privately messaged" only counts conversations
// created after a tracking start that is set at release (see
// docs/inbox-filters.md, "Unknown state and tracking starts"). A fixture
// created before that date is unknown to it, so those specs assert what holds
// on any date: the URL, the pressed state and the rows that must be absent.
// Phone and Email read the contact itself, so their rows are asserted in full.

test.describe("Comments options", () => {
  test("Marked order created lists the marked thread", async ({ page }) => {
    await openInbox(page)

    await pick(page, "Comments", "Marked order created")

    await expect.poll(() => param(page, "kind")).toBe("comment")
    await expect.poll(() => param(page, "orderMarked")).toBe("true")
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, { present: ["fay"], absent: ["gus", "eve"] })

    // Picking the option that is on turns the item off.
    await pick(page, "Comments", "Marked order created")
    await expect.poll(() => param(page, "kind")).toBeNull()
    await expect.poll(() => param(page, "orderMarked")).toBeNull()
  })

  test("From livestream and Not from livestream split the threads by the post", async ({
    page,
  }) => {
    await openInbox(page)

    await pick(page, "Comments", "From livestream")
    await expect.poll(() => param(page, "postLiveState")).toBe("live")
    await expectRows(page, { present: ["fay"], absent: ["gus"] })

    // Another option replaces the one that was on.
    await pick(page, "Comments", "Not from livestream")
    await expect.poll(() => param(page, "postLiveState")).toBe("notLive")
    await expectRows(page, { present: ["gus"], absent: ["fay"] })
  })

  test("Not yet privately messaged leaves out the thread that was answered", async ({
    page,
  }) => {
    await openInbox(page)

    await pick(page, "Comments", "Not yet privately messaged")

    await expect.poll(() => param(page, "privateReplyStatus")).toBe("notSent")
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expect(row(page, "fay")).toHaveCount(0)
  })

  test("All keeps the comment threads and clears the option", async ({
    page,
  }) => {
    await openInbox(page, "?kind=comment&orderMarked=true")
    await expectRows(page, { present: ["fay"], absent: ["gus"] })

    await pick(page, "Comments", "All")

    await expect.poll(() => param(page, "orderMarked")).toBeNull()
    expect(param(page, "kind")).toBe("comment")
    await expectRows(page, { present: ["fay", "gus"] })
  })

  test("a link with two options keeps one, and Messages drops the Comments option", async ({
    page,
  }) => {
    await openInbox(page, "?kind=comment&orderMarked=true&postLiveState=live")
    await expectRows(page, { present: ["fay"], absent: ["gus"] })

    await toolbarItem(page, "Messages").click()

    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect.poll(() => param(page, "orderMarked")).toBeNull()
    await expect.poll(() => param(page, "postLiveState")).toBeNull()
  })

  test("back and forward restore the option", async ({ page }) => {
    await openInbox(page)
    await pick(page, "Comments", "From livestream")
    await expect.poll(() => param(page, "postLiveState")).toBe("live")

    await page.goBack()
    await expect.poll(() => param(page, "postLiveState")).toBeNull()
    await expect(toolbarItem(page, "Comments")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await page.goForward()
    await expect.poll(() => param(page, "postLiveState")).toBe("live")
    await expectRows(page, { present: ["fay"], absent: ["gus"] })
  })
})

test.describe("Messages options", () => {
  // The options read the provider's routing state on the contact's inbox (see
  // `PROVIDER_AI_THREADS`). aiGuess (the AI role only inferred) and aiOld (the
  // thread expired) are in no option: they are in All only.
  test("AI turned off, AI handed over and AI handling list the conversations in that state", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    await pick(page, "Messages", "AI turned off")
    await expect.poll(() => param(page, "providerAiState")).toBe("turnedOff")
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expectUniqueRows(page, ["aiOff"])
    await expectRows(page, {
      present: ["aiOff"],
      absent: ["aiOn", "aiBack", "aiGuess", "aiOld", "cleo", "eve"],
    })

    await pick(page, "Messages", "AI handed over")
    await expect.poll(() => param(page, "providerAiState")).toBe("handedOver")
    await expectUniqueRows(page, ["aiBack"])
    await expectRows(page, {
      present: ["aiBack"],
      absent: ["aiOn", "aiOff", "aiGuess", "aiOld", "ada", "eve"],
    })

    await pick(page, "Messages", "AI handling")
    await expect.poll(() => param(page, "providerAiState")).toBe("handling")
    await expectUniqueRows(page, ["aiOn"])
    await expectRows(page, {
      present: ["aiOn"],
      absent: ["aiOff", "aiBack", "aiGuess", "aiOld", "eve", "ben", "dan"],
    })
  })

  test("is reachable with the keyboard alone", async ({ page }) => {
    await openInbox(page)
    const messages = toolbarItem(page, "Messages")

    await messages.focus()
    await page.keyboard.press("Enter")
    await expect(option(page, "All")).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await expect(option(page, "AI turned off")).toBeFocused()
    await page.keyboard.press("Enter")

    await expect.poll(() => param(page, "providerAiState")).toBe("turnedOff")
    await expect(messages).toBeFocused()
    await expect(messages).toHaveAttribute("aria-pressed", "true")
    await expect(messages).toHaveAccessibleName("Messages: AI turned off")
  })

  test("a click on the icon lists direct conversations with All selected, and a second click turns it off", async ({
    page,
  }) => {
    await openInbox(page)

    await toolbarItem(page, "Messages").click()

    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expect.poll(() => param(page, "providerAiState")).toBeNull()
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: All",
    )

    await toolbarItem(page, "Messages").click()

    await expect.poll(() => param(page, "kind")).toBeNull()
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
  })

  test("turning Messages off clears the AI option", async ({ page }) => {
    await openInbox(page, "?kind=direct&providerAiState=turnedOff")
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: AI turned off",
    )

    await toolbarItem(page, "Messages").click()

    await expect.poll(() => param(page, "providerAiState")).toBeNull()
    await expect.poll(() => param(page, "kind")).toBeNull()
  })

  test("the options are All, AI handling, AI turned off and AI handed over, in that order", async ({
    page,
  }) => {
    await openInbox(page)
    await openToolbarMenu(page, "Messages")

    await expect(page.getByRole("menuitemradio")).toHaveText([
      "All",
      "AI handling",
      "AI turned off",
      "AI handed over",
    ])
    // Nothing is on yet: the default (All) shows as the selected one.
    await expect(option(page, "All")).toHaveAttribute("aria-checked", "true")
  })

  test("a link with the old aiState opens under Messages with All selected, and still filters the list", async ({
    page,
  }) => {
    await openInbox(page, "?aiState=paused")

    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // aiState has no control any more: no AI option is selected.
    await expect(toolbarItem(page, "Messages")).toHaveAccessibleName(
      "Messages: All",
    )
    await expect.poll(() => param(page, "aiState")).toBe("paused")
    await expectRows(page, {
      present: ["cleo", "ada"],
      absent: ["eve", "ben", "dan"],
    })

    // Picking an option drops it: it could not be cleared from the toolbar.
    await pick(page, "Messages", "AI handling")
    await expect.poll(() => param(page, "aiState")).toBeNull()
    await expect.poll(() => param(page, "providerAiState")).toBe("handling")
  })
})

test.describe("Handled by menu in the header", () => {
  test("Human and Bot list the conversations the bot is paused or running on, and All clears it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)
    await expect(handledByButton(page)).toHaveAccessibleName("Handled by: All")

    await pickHandledBy(page, "Human")
    await expect.poll(() => param(page, "botCategory")).toBe("human")
    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )
    await expectRows(page, {
      present: ["cleo", "ada"],
      absent: ["eve", "ben", "dan"],
    })

    await pickHandledBy(page, "Bot")
    await expect.poll(() => param(page, "botCategory")).toBe("bot")
    await expectRows(page, {
      present: ["eve", "ben", "dan"],
      absent: ["cleo", "ada"],
    })

    await pickHandledBy(page, "All")
    await expect.poll(() => param(page, "botCategory")).toBeNull()
  })

  test("an AI option and Handled by are independent: both apply, and neither resets the other", async ({
    page,
  }) => {
    await openInbox(page, "?botCategory=human")

    // The thread aiOn is AI handling and its bot is on (Bot); cleo is Human but has no routing state.
    await pick(page, "Messages", "AI handling")
    await expect.poll(() => param(page, "providerAiState")).toBe("handling")
    await expect.poll(() => param(page, "botCategory")).toBe("human")
    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )
    await expectRows(page, { present: [], absent: ["aiOn", "cleo"] })

    await pickHandledBy(page, "Bot")
    await expect.poll(() => param(page, "botCategory")).toBe("bot")
    await expect.poll(() => param(page, "providerAiState")).toBe("handling")
    await expect.poll(() => param(page, "kind")).toBe("direct")
    await expectRows(page, { present: ["aiOn"], absent: ["aiOff", "eve"] })
  })

  test("is reachable with the keyboard alone", async ({ page }) => {
    await openInbox(page)
    const button = handledByButton(page)

    await button.focus()
    await page.keyboard.press("Enter")
    await expect(option(page, "All")).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    await expect(option(page, "Human")).toBeFocused()
    await page.keyboard.press("Enter")

    await expect.poll(() => param(page, "botCategory")).toBe("human")
    await expect(button).toBeFocused()
  })

  test("a link with botCategory=human opens on Human and does not light Messages", async ({
    page,
  }) => {
    await openInbox(page, "?botCategory=human")

    await expect(handledByButton(page)).toHaveAccessibleName(
      "Handled by: Human",
    )
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "false",
    )
    // The funnel's badge does not count it.
    await expect(funnelButton(page)).toHaveAccessibleName("Filters")
  })
})

/** The rows of the E2E set that are not comment threads, by what their contact has. */
const OTHER_CONTACTS = ["eve", "ada", "cleo", "ben", "dan", "live"] as const

test.describe("Phone menu", () => {
  test("opens with Has phone selected while the filter is off, and a click on the icon applies it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)
    await expect(toolbarItem(page, "Phone")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await openToolbarMenu(page, "Phone")
    await expect(option(page, "Has phone number")).toBeChecked()
    await expect(option(page, "No phone number")).not.toBeChecked()
    await page.keyboard.press("Escape")

    await toolbarItem(page, "Phone").click()
    await expect.poll(() => param(page, "hasPhone")).toBe("true")
    await expect(toolbarItem(page, "Phone")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["hana"],
      absent: [...OTHER_CONTACTS, "ivy", "zed", "fay", "gus"],
    })

    // A second click on the icon turns it off.
    await toolbarItem(page, "Phone").click()
    await expect.poll(() => param(page, "hasPhone")).toBeNull()
  })

  test("Has phone number picked from the menu lists the contact with a phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    await pick(page, "Phone", "Has phone number")

    await expect.poll(() => param(page, "hasPhone")).toBe("true")
    await expectRows(page, { present: ["hana"], absent: ["eve", "ivy"] })

    // Picking the option that is on turns the item off.
    await pick(page, "Phone", "Has phone number")
    await expect.poll(() => param(page, "hasPhone")).toBeNull()
  })

  test("No phone number lists every contact without one and never the contact with one", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    await pick(page, "Phone", "No phone number")

    await expect.poll(() => param(page, "hasPhone")).toBe("false")
    await expect(toolbarItem(page, "Phone")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, {
      present: ["eve", "ivy", "zed"],
      absent: ["hana"],
    })

    // With No phone on, Has phone switches it without leaving the filter.
    await pick(page, "Phone", "Has phone number")
    await expect.poll(() => param(page, "hasPhone")).toBe("true")
    await expectRows(page, { present: ["hana"], absent: ["eve"] })
  })

  test("an old link with hasPhone=false opens the No phone number option", async ({
    page,
  }) => {
    await openInbox(page, "?hasPhone=false")
    await expect(toolbarItem(page, "Phone")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await openToolbarMenu(page, "Phone")
    await expect(option(page, "No phone number")).toBeChecked()
  })
})

test.describe("Email menu", () => {
  test("opens with Has email address selected while the filter is off, and a click on the icon applies it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)
    await expect(toolbarItem(page, "Email")).toHaveAttribute(
      "aria-pressed",
      "false",
    )

    await openToolbarMenu(page, "Email")
    await expect(option(page, "Has email address")).toBeChecked()
    await expect(option(page, "No email address")).not.toBeChecked()
    await page.keyboard.press("Escape")

    await toolbarItem(page, "Email").click()
    await expect.poll(() => param(page, "hasEmail")).toBe("true")
    await expectRows(page, {
      present: ["hana", "eve"],
      absent: ["ivy", "zed"],
    })

    await toolbarItem(page, "Email").click()
    await expect.poll(() => param(page, "hasEmail")).toBeNull()
  })

  test("No email address lists the contacts whose email is missing or empty", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    await pick(page, "Email", "No email address")

    await expect.poll(() => param(page, "hasEmail")).toBe("false")
    await expect(toolbarItem(page, "Email")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    // Ivy has no email and Zed has an empty one: both are "no email".
    await expectRows(page, {
      present: ["ivy", "zed"],
      absent: ["hana", "eve", ...OTHER_CONTACTS.slice(1)],
    })
  })

  test("Phone and Email combine, and each keeps its own value", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page)

    await pick(page, "Phone", "No phone number")
    await pick(page, "Email", "No email address")

    await expect.poll(() => param(page, "hasPhone")).toBe("false")
    await expect.poll(() => param(page, "hasEmail")).toBe("false")
    await expectRows(page, {
      present: ["ivy", "zed"],
      absent: ["hana", "eve"],
    })
  })

  test("hasEmail=false survives a reload and back / forward", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1400 })
    await openInbox(page, "?hasEmail=false")
    await expect(toolbarItem(page, "Email")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await expectRows(page, { present: ["ivy"], absent: ["hana"] })

    await page.reload()
    await expect(toolbar(page)).toBeVisible()
    await expect.poll(() => param(page, "hasEmail")).toBe("false")
    await openToolbarMenu(page, "Email")
    await expect(option(page, "No email address")).toBeChecked()
    await page.keyboard.press("Escape")

    // Turning it off removes the parameter; back restores false.
    await toolbarItem(page, "Email").click()
    await expect.poll(() => param(page, "hasEmail")).toBeNull()
    await page.goBack()
    await expect.poll(() => param(page, "hasEmail")).toBe("false")
  })
})

test.describe("order mark menu item", () => {
  // The mark is an item of the conversation's action menu; the thread shows it
  // as a non-interactive "Order created" badge.
  // Exact and case-sensitive: the contact filter dialog's "More Options"
  // button has the same words in another case, and a substring match would
  // take it.
  const moreOptions = (page: Page) =>
    page.getByRole("button", { name: "More options", exact: true })
  const chooseOrderMark = async (
    page: Page,
    name: "Mark as order created" | "Remove the order mark",
  ): Promise<void> => {
    await moreOptions(page).click()
    await page.getByRole("menuitem", { name }).click()
  }

  test("marks and unmarks a comment thread, and the mark survives a reload", async ({
    page,
  }) => {
    await openInbox(page, "?kind=comment")
    await row(page, "gus").first().click()
    const badge = page.getByText("Order created", { exact: true })
    await expect(badge).toHaveCount(0)

    try {
      await chooseOrderMark(page, "Mark as order created")
      await expect(badge).toBeVisible()

      await page.reload()
      await expect(
        page.getByText("Order created", { exact: true }),
      ).toBeVisible()

      // The list filtered by the mark now holds the thread.
      await openInbox(page, "?kind=comment&orderMarked=true")
      await expectRows(page, { present: ["fay", "gus"] })
    } finally {
      // Leave the fixture as setup made it: gus is not marked.
      await openInbox(page, "?kind=comment")
      await row(page, "gus").first().click()
      await moreOptions(page).click()
      // isVisible() does not wait: first wait until the menu shows its order
      // item (either wording), then decide whether there is a mark to remove.
      await expect(
        page.getByRole("menuitem", {
          name: /^(Mark as order created|Remove the order mark)$/,
        }),
      ).toBeVisible()
      const remove = page.getByRole("menuitem", {
        name: "Remove the order mark",
      })
      if (await remove.isVisible()) {
        await remove.click()
        await expect(
          page.getByText("Order created", { exact: true }),
        ).toHaveCount(0)
      } else {
        await page.keyboard.press("Escape")
      }
    }
  })
})
