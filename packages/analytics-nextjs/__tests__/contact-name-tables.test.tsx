import { NextIntlClientProvider } from "next-intl"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import type { StoreApi } from "zustand/vanilla"
import { CommentAutomationErrorLogsTable } from "../src/components/charts/comment-automation-error-logs-table"
import { MagicLinkContactsTable } from "../src/components/charts/magic-link-contacts-table"
import { ReflinkContactsTable } from "../src/components/charts/reflink-contacts-table"
import {
  type AnalysisStore,
  createAnalysisStore,
} from "../src/provider/analysis-store"
import { AnalysisStoreContext } from "../src/provider/analysis-store-context"
import type { AnalyticsApi } from "../src/provider/analytics-api-context"

/**
 * The name these tables show is the contact's `fullName`, as the inbox shows
 * it, not first name + last name joined again ("Bence Nagy" for a contact whose
 * channel name is "Nagy Laszlo Bence").
 */

let container: HTMLDivElement
let root: Root

const messages = {
  fields: {
    name: { label: "Name" },
    source: { label: "Source" },
    noResults: { label: "No results" },
    type: { label: "Type" },
    description: { label: "Description" },
    contact: { label: "Contact" },
  },
  analytics: { date: "Date", publicReply: "Public", privateReply: "Private" },
  errorLogs: { title: "Errors" },
  actions: { search: "Search" },
}

const flowContact = (fullName: string | null, sourceId: string | null) => ({
  contactId: "c-1",
  contactInboxId: "ci-1",
  firstName: "Bence",
  lastName: "Nagy",
  fullName,
  sourceId,
  avatar: null,
  channel: "messenger",
  conversationId: "conv-1",
  occurredAt: "2026-12-01T10:00:00.000Z",
})

const render = (store: StoreApi<AnalysisStore>, ui: React.ReactElement) =>
  act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <AnalysisStoreContext.Provider value={store}>
          {ui}
        </AnalysisStoreContext.Provider>
      </NextIntlClientProvider>,
    )
  })

describe("contact name in analytics tables", () => {
  let store: StoreApi<AnalysisStore>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    store = createAnalysisStore({} as AnalyticsApi)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test.each([
    ["magic link", "magicLinkContacts", <MagicLinkContactsTable key="m" />],
    ["reflink", "reflinkContacts", <ReflinkContactsTable key="r" />],
  ] as const)("%s table shows the full name, falling back to the source id", (_name, stateKey, table) => {
    store.setState({
      [stateKey]: [flowContact("Nagy Laszlo Bence", "psid-1")],
    })
    render(store, table)
    expect(container.textContent).toContain("Nagy Laszlo Bence")
    expect(container.textContent).not.toContain("Bence Nagy")

    store.setState({ [stateKey]: [flowContact(null, "psid-1")] })
    render(store, table)
    expect(container.querySelector("td.font-medium")?.textContent).toBe(
      "psid-1",
    )
  })

  test("comment automation error table shows the full name, or a dash without a contact", () => {
    const row = (id: string, contact: object | null) => ({
      id,
      replyChannel: "public",
      replyType: "text",
      errorDetail: "boom",
      httpCode: null,
      commentText: null,
      contact,
      occurredAt: "2026-12-01T10:00:00.000Z",
    })
    store.setState({
      commentAutomationErrors: [
        row("1", {
          firstName: "Bence",
          lastName: "Nagy",
          fullName: "Nagy Laszlo Bence",
          avatar: null,
        }),
        row("2", null),
      ],
    })

    render(store, <CommentAutomationErrorLogsTable />)

    const names = [...container.querySelectorAll("span.font-medium")].map(
      (el) => el.textContent,
    )
    expect(names).toEqual(["Nagy Laszlo Bence", "-"])
  })
})
