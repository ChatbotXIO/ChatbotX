import { expect, type Route, test } from "@playwright/test"
import { callApi, findConversation, sendInbound } from "./fixtures/api"
import { contactEmail, readFixtureState } from "./fixtures/environment"
import { expectRows, openInbox, row, toolbarItem } from "./inbox"

const LIST_REQUEST =
  "**/rpc/conversationsAPI/listConversationsByPOSTAuthenticatedAPI"
const REALTIME_WAIT_MS = 60_000

test.describe("the list while filters change", () => {
  test("a filter change during a slow page load never shows stale rows", async ({
    page,
  }) => {
    await openInbox(page)
    await toolbarItem(page, "Unread").click()
    await expectRows(page, { present: ["eve"], absent: ["ben", "cleo"] })

    let held: Route | undefined
    await page.route(LIST_REQUEST, async (route) => {
      if (held) {
        await route.continue()
        return
      }
      // The first list request after this point (Unread off, the whole list) stays pending.
      held = route
    })

    await toolbarItem(page, "Unread").click()
    await expect.poll(() => held !== undefined).toBe(true)
    const heldRequest = held?.request()
    // The filter changes again while the whole list is still on its way. The
    // store aborts the superseded request (chat-store.ts), so the browser
    // cancels it; if it did not, its answer, which holds the read rows, would
    // arrive after the fresh Unread list and replace it.
    await toolbarItem(page, "Unread").click()
    await expectRows(page, { present: ["eve"], absent: ["ben", "cleo"] })

    // Let the held request go and wait until it has settled: cancelled, or
    // answered with its whole body read. Then give the page a task and two
    // frames, enough for it to parse and commit anything it received.
    await held?.continue().catch(() => undefined)
    const staleResponse = await heldRequest?.response().catch(() => null)
    await staleResponse?.finished().catch(() => null)
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(
            () =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            0,
          ),
        ),
    )

    // Ben and Cleo are read: only the stale whole list contains them.
    await expectRows(page, { present: ["eve"], absent: ["ben", "cleo"] })
    await expect(toolbarItem(page, "Unread")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })

  test("a new inbound message adds a row and a read removes it while filtered", async ({
    page,
  }) => {
    // Two waits of up to REALTIME_WAIT_MS each.
    test.setTimeout(REALTIME_WAIT_MS * 3)
    const { channelToken, workspaceToken } = readFixtureState()
    await openInbox(page, "?unread=true")
    await expectRows(page, { present: ["eve"], absent: ["live"] })

    try {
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
          text: `E2E live ${stamp}`,
        },
      })
      await expect(row(page, "live").first()).toBeVisible({
        timeout: REALTIME_WAIT_MS,
      })

      const live = await findConversation(workspaceToken, contactEmail("live"))
      await callApi(workspaceToken, "POST", `/v1/conversations/${live.id}/read`)
      await expect(row(page, "live")).toHaveCount(0, {
        timeout: REALTIME_WAIT_MS,
      })
    } finally {
      // Back to "read and replied", so the suite can run again without a new setup.
      const live = await findConversation(workspaceToken, contactEmail("live"))
      await callApi(
        workspaceToken,
        "POST",
        `/v1/contacts/id:${live.contactId}/messages`,
        { text: "E2E reply to live" },
      )
      await callApi(workspaceToken, "POST", `/v1/conversations/${live.id}/read`)
    }
  })
})
