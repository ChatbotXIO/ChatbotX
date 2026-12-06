// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
    t.has = () => true
    return t
  },
  useFormatter: () => ({
    number: (value: number, options?: { currency?: string }) =>
      options?.currency ? `${value} ${options.currency}` : String(value),
    dateTime: () => "when",
    list: (items: string[]) => items.join(", "),
  }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

const { EventsList } = await import(
  "@/features/conversions/components/events-list"
)

const baseEvent = {
  id: "mc_1",
  platform: "meta",
  destination: {
    key: "meta:messenger:1",
    kind: "messengerPage",
    name: "Shop A",
  },
  event: "purchase",
  eventName: "Purchase",
  source: "manual",
  sourceLabel: "An Nguyen",
  rule: null,
  status: "sent",
  failure: null,
  value: "350000",
  currency: "VND",
  customer: { contactId: "9", name: "Lan Tran", matchedAs: "chat" },
  isTest: false,
  occurredAt: new Date("2026-12-04T10:00:00Z"),
}

describe("Events list", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (items: Record<string, unknown>[], onOpen = vi.fn()) => {
    act(() => {
      root.render(
        // The fixtures carry exactly the fields the list reads.
        <EventsList items={items as never} onOpen={onOpen} />,
      )
    })
    return onOpen
  }
  const table = () => container.querySelector("table")?.textContent ?? ""

  test("a row reads Event with its value, the customer and how they were matched, the destination, source and status", () => {
    render([baseEvent])

    const text = table()
    expect(text).toContain(
      "metaConversions.fields.eventType.purchase · 350000 VND",
    )
    expect(text).toContain("Lan Tran")
    expect(text).toContain("conversions.events.matchedChat")
    expect(text).toContain("conversions.kind.messenger · Shop A")
    expect(text).toContain("conversions.source.manual")
    expect(text).toContain("An Nguyen")
    expect(text).toContain("conversions.events.status.sent")
  })

  test("an in-store customer without a name reads In-store customer, with no phone or email to leak", () => {
    render([
      {
        ...baseEvent,
        customer: { contactId: null, name: null, matchedAs: "inStore" },
      },
    ])

    expect(table()).toContain("conversions.events.inStoreCustomer")
    expect(table()).toContain("conversions.events.matchedInStore")
  })

  test("a removed customer and a removed destination fall back to plain words", () => {
    render([
      {
        ...baseEvent,
        destination: { ...baseEvent.destination, name: null },
        customer: { contactId: null, name: null, matchedAs: "chat" },
      },
    ])

    expect(table()).toContain("conversions.events.customerRemoved")
    expect(table()).toContain("conversions.events.destinationRemoved")
  })

  test("a failed event gives its plain one-line reason; a test send wears a Test badge", () => {
    render([
      {
        ...baseEvent,
        status: "skipped",
        failure: { code: "noClickId", message: "raw" },
        isTest: true,
      },
    ])

    expect(table()).toContain("conversions.events.status.skipped")
    expect(table()).toContain("conversions.events.failure.noClickId")
    expect(table()).not.toContain("raw")
    expect(table()).toContain("conversions.events.test")
  })

  test("a Google conversion that is still being handled reads with Google's wording", () => {
    render([
      {
        ...baseEvent,
        id: "ga_1",
        platform: "google",
        event: "googleConversion",
        eventName: "Order",
        status: "processing",
        value: null,
        currency: null,
        destination: {
          key: "googleAds:1",
          kind: "googleAdsAccount",
          name: "Ads",
        },
      },
    ])

    expect(table()).toContain("conversions.events.googleStatus.processing")
    expect(table()).toContain("conversions.kind.google · Ads")
  })

  test("an Auto send event shows its rule as a sentence", () => {
    render([
      {
        ...baseEvent,
        source: "autoSend",
        sourceLabel: null,
        rule: {
          id: "5",
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderPaid"] },
        },
      },
    ])

    expect(table()).toContain("conversions.rule.sentence")
  })

  test("clicking the event title opens it, in the table and in the phone cards alike", () => {
    const onOpen = render([baseEvent])

    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("table button, ul button"),
    )
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      act(() => {
        button.click()
      })
    }
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(onOpen).toHaveBeenCalledWith("mc_1")
  })
})
