// @vitest-environment jsdom

import type { TenantSettings } from "@chatbotx.io/business"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ReviewHeader } from "@/features/conversations/components/review-header"
import type { ConversationReviewResource } from "@/features/conversations/schema/resource"
import { TenantProvider } from "@/features/tenant/tenant-settings-provider"
import { WorkspaceDisplaySettingsProvider } from "@/features/workspaces/provider/workspace-display-settings-provider"

// The key and its values, so a test sees which sentence and which names the
// header asked for without depending on the English copy.
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    dateTime: (value: Date, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", { timeZone: "UTC", ...options }).format(
        value,
      ),
  }),
}))
vi.mock("@/features/contact-filter/lib/timezone", () => ({
  getBrowserTimezone: () => "UTC",
}))

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const review = (
  overrides: Partial<ConversationReviewResource> = {},
): ConversationReviewResource => ({
  id: "review-1",
  inboxId: "inbox-1",
  inboxConnected: true,
  provider: "facebook",
  recommendation: "positive",
  rating: null,
  text: "Lovely staff",
  reviewerName: "Ada Lovelace",
  providerReviewKey: "page_1_review_1",
  isReviewerThread: true,
  detailsReceived: true,
  createdAt: new Date("2026-12-05T09:00:00Z"),
  providerCreatedAt: new Date("2026-11-20T08:00:00Z"),
  deletedAt: null,
  ...overrides,
})

type HeaderConversation = Parameters<typeof ReviewHeader>[0]["conversation"]

const thread = (
  overrides: Partial<HeaderConversation> = {},
): HeaderConversation => ({
  sourceId: "review:review-1",
  review: review(),
  contact: { fullName: "Ada (contact)" },
  contactInboxes: [
    { inboxId: "inbox-other", inbox: { name: "Other Page" } },
    { inboxId: "inbox-1", inbox: { name: "Acme Page" } },
  ],
  ...overrides,
})

const render = (conversation: HeaderConversation) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <TenantProvider
        settings={
          { name: "Acme Chat", storageUrl: "" } as unknown as TenantSettings
        }
      >
        <WorkspaceDisplaySettingsProvider timeDisplayFormat="24-hour">
          <ReviewHeader conversation={conversation} />
        </WorkspaceDisplaySettingsProvider>
      </TenantProvider>,
    )
  })
  return container
}

const notices = (view: HTMLElement) =>
  Array.from(view.querySelectorAll('[role="status"]')).map(
    (notice) => notice.textContent,
  )

describe("ReviewHeader", () => {
  test("shows the verdict with the reviewer and the Page of the review's own inbox, the text and the date it was written", () => {
    const view = render(thread({ review: review({ rating: 4 }) }))

    expect(view.textContent).toContain(
      'reviews.recommends {"name":"Ada Lovelace","page":"Acme Page"}',
    )
    expect(view.textContent).toContain("Lovely staff")
    expect(view.textContent).toContain(
      'reviews.reviewedOn {"date":"11/20/2026"}',
    )
    expect(view.textContent).not.toContain("reviews.firstSeenOn")
    expect(view.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      'reviews.rating {"rating":4,"max":5}',
    )
    expect(notices(view)).toEqual([])
  })

  test("a negative review says it does not recommend", () => {
    const view = render(
      thread({ review: review({ recommendation: "negative" }) }),
    )
    expect(view.textContent).toContain("reviews.doesNotRecommend")
  })

  test("no verdict line when the provider gave no recommendation, and no stars without a rating", () => {
    const view = render(thread({ review: review({ recommendation: null }) }))
    expect(view.textContent).not.toContain("reviews.recommends")
    expect(view.textContent).not.toContain("reviews.doesNotRecommend")
    expect(view.querySelector('[role="img"]')).toBeNull()
    expect(view.textContent).toContain("Lovely staff")
  })

  test("a review whose add was never seen says when it was first seen, never an edit's time as its date", () => {
    const view = render(thread({ review: review({ providerCreatedAt: null }) }))
    expect(view.textContent).toContain(
      'reviews.firstSeenOn {"date":"12/05/2026"}',
    )
    expect(view.textContent).not.toContain("reviews.reviewedOn")
  })

  test("in the reviewer's thread an unnamed reviewer is the contact; in a commenter's thread it is a generic reviewer", () => {
    const asReviewer = render(
      thread({ review: review({ reviewerName: null }) }),
    )
    expect(asReviewer.textContent).toContain('"name":"Ada (contact)"')
    act(() => root?.unmount())
    container?.remove()

    const asCommenter = render(
      thread({
        review: review({ reviewerName: null, isReviewerThread: false }),
      }),
    )
    expect(asCommenter.textContent).toContain("reviews.reviewerFallback")
    expect(asCommenter.textContent).not.toContain("Ada (contact)")
  })

  test("a removed review says so, and its text is dimmed", () => {
    const view = render(
      thread({
        review: review({ deletedAt: new Date("2026-12-06T00:00:00Z") }),
      }),
    )
    expect(notices(view)).toEqual(["reviews.deletedByReviewer"])
    expect(view.querySelector("p.opacity-50")?.textContent).toBe("Lovely staff")
  })

  test("a disconnected Page tells how to reply again", () => {
    const view = render(thread({ review: review({ inboxConnected: false }) }))
    expect(notices(view)).toEqual(["reviews.inboxDisconnected"])
  })

  test("a review known only through its comments says its details were not received", () => {
    const view = render(
      thread({
        review: review({
          detailsReceived: false,
          recommendation: null,
          text: null,
          reviewerName: null,
          providerCreatedAt: null,
        }),
      }),
    )
    expect(notices(view)).toEqual(["reviews.detailsNotReceived"])
    expect(view.textContent).toContain("reviews.firstSeenOn")
  })

  test("every notice that applies shows, each with an icon and as a status", () => {
    const view = render(
      thread({
        review: review({
          deletedAt: new Date("2026-12-06T00:00:00Z"),
          inboxConnected: false,
          detailsReceived: false,
        }),
      }),
    )
    expect(notices(view)).toEqual([
      "reviews.deletedByReviewer",
      "reviews.inboxDisconnected",
      "reviews.detailsNotReceived",
    ])
    for (const notice of Array.from(view.querySelectorAll('[role="status"]'))) {
      expect(notice.querySelector("svg")).not.toBeNull()
    }
  })

  test("a review the server no longer has says it is unavailable, in the tenant's own product name", () => {
    const view = render(thread({ review: null }))
    expect(notices(view)).toEqual(['reviews.unavailable {"brand":"Acme Chat"}'])
    expect(view.textContent).not.toContain("reviews.reviewedOn")
  })

  test("while the review has not loaded only a skeleton shows, never the unavailable text", () => {
    const view = render(thread({ review: undefined }))
    expect(
      view.querySelectorAll('[data-slot="skeleton"]').length,
    ).toBeGreaterThan(0)
    expect(view.textContent).toBe("")
    expect(notices(view)).toEqual([])
  })

  test("the header is a labelled region that wraps instead of overflowing", () => {
    const view = render(thread())
    const region = view.querySelector("section")
    expect(region?.getAttribute("aria-label")).toBe("reviews.headerLabel")
    expect(region?.className).toContain("min-w-0")
    expect(view.querySelector("a")).toBeNull()
  })
})
