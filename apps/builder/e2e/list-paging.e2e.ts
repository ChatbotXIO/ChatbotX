import { expect, type Route, test } from "@playwright/test"
import { callApi } from "./fixtures/api"
import { readFixtureState } from "./fixtures/environment"
import { openInbox, toolbarItem } from "./inbox"

const LIST_REQUEST =
  "**/rpc/conversationsAPI/listConversationsByPOSTAuthenticatedAPI"
const FIRST_PAGE_ROWS = 2
const NEXT_CURSOR = "e2e-next-page"

/** The RPC answer: the rows, and `meta` entries that address them by index (dates). */
type ListAnswer = {
  json: { data: unknown[]; nextCursor: string | null }
  meta?: unknown[][]
}

const rowIndexOf = (entry: unknown[]): number | null =>
  entry[1] === "data" && typeof entry[2] === "number" ? entry[2] : null

/** Rows `from..to` of a real answer as a page of their own, with the cursor given. */
const pageOf = (
  answer: ListAnswer,
  from: number,
  to: number,
  nextCursor: string | null,
): ListAnswer => ({
  json: { ...answer.json, data: answer.json.data.slice(from, to), nextCursor },
  meta: (answer.meta ?? [])
    .filter((entry) => {
      const index = rowIndexOf(entry)
      return index === null || (index >= from && index < to)
    })
    .map((entry) => {
      const index = rowIndexOf(entry)
      return index === null
        ? entry
        : [entry[0], "data", index - from, ...entry.slice(3)]
    }),
})

test.describe("a list that does not fill the screen", () => {
  test("asks for the next page without a scroll, and a failed page offers Retry", async ({
    page,
  }) => {
    await openInbox(page)

    let whole: ListAnswer | undefined
    let nextPageRequests = 0
    let failsNextPage = true
    // The fixture list fits one page: serve it as two, the second failing once.
    await page.route(LIST_REQUEST, async (route: Route) => {
      const sent = route.request().postDataJSON() as {
        json?: { cursor?: string }
      }
      if (!sent.json?.cursor) {
        const response = await route.fetch()
        whole = (await response.json()) as ListAnswer
        await route.fulfill({
          response,
          json: pageOf(whole, 0, FIRST_PAGE_ROWS, NEXT_CURSOR),
        })
        return
      }
      nextPageRequests += 1
      if (failsNextPage) {
        failsNextPage = false
        await route.fulfill({ status: 500, json: { json: {} } })
        return
      }
      if (!whole) {
        throw new Error("The next page was asked before the first one")
      }
      await route.fulfill({
        status: 200,
        json: pageOf(whole, FIRST_PAGE_ROWS, whole.json.data.length, null),
      })
    })

    // A filter change makes the browser load the first page itself.
    await toolbarItem(page, "Messages").click()

    // Two rows cannot be scrolled: the list asks for the next page on its own.
    await expect.poll(() => nextPageRequests).toBe(1)
    const retry = page.getByRole("button", { name: "Retry" })
    await expect(retry).toBeVisible()
    await expect(page.getByRole("alert").filter({ has: retry })).toBeVisible()
    // The failure is not asked again by itself, and the filter is still applied.
    expect(nextPageRequests).toBe(1)
    await expect(page).toHaveURL(/kind=direct/)

    await retry.click()
    await expect.poll(() => nextPageRequests).toBe(2)
    await expect(retry).toHaveCount(0)
    // The rows of the second page are in the list now.
    await expect
      .poll(() => page.locator("[data-item-index]").count())
      .toBeGreaterThan(FIRST_PAGE_ROWS)
    // The last page has no cursor: nothing more is asked.
    expect(nextPageRequests).toBe(2)
    await expect(toolbarItem(page, "Messages")).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })
})

test.describe("the public route of the website values", () => {
  test("is not taken for a conversation id", async () => {
    const { workspaceToken } = readFixtureState()
    const response = await callApi<{ data: unknown[] }>(
      workspaceToken,
      "GET",
      "/v1/conversations/website-sources?referenceType=webPage",
    )

    expect(response.status).toBe(200)
    expect(response.body.data.length).toBeGreaterThan(0)
  })
})
