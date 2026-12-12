import { expect, test } from "@playwright/test"
import { callApi, findConversation, sendInbound } from "./fixtures/api"
import { contactEmail, readFixtureState } from "./fixtures/environment"
import {
  expectRows,
  openInbox,
  openToolbarMenu,
  param,
  toolbarItem,
} from "./inbox"

const REALTIME_WAIT_MS = 60_000

/**
 * Completing a task is an archive. The specs use the contact `live`, which
 * setup puts back to "read and replied" and open, and give it back the same way.
 */
const completeLive = async (): Promise<string> => {
  const { workspaceToken } = readFixtureState()
  const live = await findConversation(workspaceToken, contactEmail("live"))
  const archived = await callApi(
    workspaceToken,
    "POST",
    `/v1/conversations/${live.id}/archive`,
  )
  expect(archived.status).toBe(200)
  return live.id
}

const reopenLive = async (conversationId: string): Promise<void> => {
  const { workspaceToken } = readFixtureState()
  await callApi(
    workspaceToken,
    "POST",
    `/v1/conversations/${conversationId}/unarchive`,
  )
}

test.describe("Tasks", () => {
  test("All is the default, Open hides the completed tasks and Closed lists only them; the URL never carries All", async ({
    page,
  }) => {
    const conversationId = await completeLive()
    try {
      await openInbox(page)
      await expect(toolbarItem(page, "Tasks")).toHaveAttribute(
        "aria-pressed",
        "false",
      )
      await expectRows(page, { present: ["live", "eve", "ben"] })

      await openToolbarMenu(page, "Tasks")
      await expect(
        page.getByRole("menuitemradio", { name: "All" }),
      ).toHaveAttribute("aria-checked", "true")
      await page.getByRole("menuitemradio", { name: "Closed" }).click()
      await expect.poll(() => param(page, "resolution")).toBe("closed")
      await expect(toolbarItem(page, "Tasks")).toHaveAttribute(
        "aria-pressed",
        "true",
      )
      await expectRows(page, {
        present: ["live"],
        absent: ["eve", "ada", "cleo", "ben", "dan"],
      })

      await openToolbarMenu(page, "Tasks")
      await page.getByRole("menuitemradio", { name: "Open" }).click()
      await expect.poll(() => param(page, "resolution")).toBe("open")
      await expectRows(page, { present: ["eve", "ben"], absent: ["live"] })

      await openToolbarMenu(page, "Tasks")
      await page.getByRole("menuitemradio", { name: "All" }).click()
      await expect.poll(() => param(page, "resolution")).toBeNull()
      await expectRows(page, { present: ["live", "eve", "ben"] })
      await expect(toolbarItem(page, "Tasks")).toHaveAttribute(
        "aria-pressed",
        "false",
      )
    } finally {
      await reopenLive(conversationId)
    }
  })

  test("a click on the unlit icon only opens the menu, a click on the lit icon goes back to All, and a link that spells All out opens the plain list", async ({
    page,
  }) => {
    const conversationId = await completeLive()
    try {
      // A link that spells the default out reads as the plain list (unlit, both kinds of rows).
      await openInbox(page, "?resolution=all")
      await expect(toolbarItem(page, "Tasks")).toHaveAttribute(
        "aria-pressed",
        "false",
      )
      await expectRows(page, { present: ["eve", "live"] })

      await toolbarItem(page, "Tasks").click()
      await expect(
        page.getByRole("menuitemradio", { name: "All" }),
      ).toBeVisible()
      await expect.poll(() => param(page, "resolution")).toBe("all")
      await page.keyboard.press("Escape")

      await openInbox(page, "?resolution=closed")
      await expectRows(page, { present: ["live"], absent: ["eve"] })
      await toolbarItem(page, "Tasks").click()
      await expect.poll(() => param(page, "resolution")).toBeNull()
      await expectRows(page, { present: ["eve", "live"] })
    } finally {
      await reopenLive(conversationId)
    }
  })

  test("the submenu is reachable and operable from the keyboard", async ({
    page,
  }) => {
    const conversationId = await completeLive()
    try {
      await openInbox(page)
      await toolbarItem(page, "Tasks").focus()
      await page.keyboard.press("Enter")
      // The first option is All (on); Open and Closed follow.
      await expect(
        page.getByRole("menuitemradio", { name: "All" }),
      ).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowDown")
      await expect(
        page.getByRole("menuitemradio", { name: "Closed" }),
      ).toBeFocused()
      await page.keyboard.press("Enter")
      await expect.poll(() => param(page, "resolution")).toBe("closed")
      await expect(toolbarItem(page, "Tasks")).toBeFocused()
    } finally {
      await reopenLive(conversationId)
    }
  })

  test("a new customer message reopens a completed task: it leaves Closed and is in the default list", async ({
    page,
  }) => {
    // Two waits of up to REALTIME_WAIT_MS each.
    test.setTimeout(REALTIME_WAIT_MS * 3)
    const { channelToken, workspaceToken } = readFixtureState()
    await completeLive()
    try {
      await openInbox(page, "?resolution=closed")
      await expectRows(page, { present: ["live"] })

      const stamp = Date.now().toString(36)
      await sendInbound(channelToken, {
        contact: {
          sourceId: "e2e-inbox-live",
          firstName: "E2E",
          lastName: "Live",
          email: contactEmail("live"),
        },
        message: {
          sourceId: `e2e-inbox-live-${stamp}`,
          text: `E2E reopen ${stamp}`,
        },
      })

      // The message event re-checks the list, which no longer holds the row.
      await expect(page.getByText("E2E Live", { exact: true })).toHaveCount(0, {
        timeout: REALTIME_WAIT_MS,
      })

      await openInbox(page)
      await expectRows(page, { present: ["live", "eve"] })
    } finally {
      // Back to "read and replied" and open, so the suite can run again without a new setup.
      const live = await findConversation(workspaceToken, contactEmail("live"))
      await callApi(
        workspaceToken,
        "POST",
        `/v1/contacts/id:${live.contactId}/messages`,
        { text: "E2E reply to live" },
      )
      await callApi(workspaceToken, "POST", `/v1/conversations/${live.id}/read`)
      await reopenLive(live.id)
    }
  })

  test("the conversation menu says Complete task", async ({ page }) => {
    await openInbox(page)
    await page.getByText("E2E Live", { exact: true }).first().click()
    await page.getByRole("button", { name: "More options" }).click()
    await expect(
      page.getByRole("menuitem", { name: "Complete task" }),
    ).toBeVisible()
    await expect(page.getByRole("menuitem", { name: /archive/i })).toHaveCount(
      0,
    )
  })
})
