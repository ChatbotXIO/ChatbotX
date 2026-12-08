// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  retry: vi.fn(),
  resend: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  dateTimeCalls: [] as Date[],
}))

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
    dateTime: (date: Date) => {
      mocks.dateTimeCalls.push(date)
      return "when"
    },
    list: (items: string[]) => items.join(", "),
  }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    conversionsAPI: {
      key: () => ["conversionsAPI"],
      getEvent: {
        queryOptions: (
          input: { input: unknown } & Record<string, unknown>,
        ) => ({
          ...input,
          queryKey: ["getEvent", input.input],
          queryFn: () => mocks.getEvent(input.input),
        }),
      },
    },
  },
}))
vi.mock("@/features/conversions/actions/event", () => ({
  retryConversionEventAction: mocks.retry,
  resendConversionEventAction: mocks.resend,
}))

const { EventDetailDrawer } = await import(
  "@/features/conversions/components/event-detail-drawer"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()

const OPEN = { allowed: true }
const closed = (reason: string) => ({ allowed: false, reason })

const item = (overrides: Record<string, unknown> = {}) => ({
  id: "mc_1",
  platform: "meta",
  destination: {
    key: "meta:messenger:1",
    kind: "messengerPage",
    name: "Shop A",
  },
  channel: "messenger",
  event: "purchase",
  eventName: "Purchase",
  source: "flow",
  sourceLabel: "Welcome flow",
  rule: null,
  rawSource: "flow",
  status: "failed",
  failure: { code: "deliveryFailed", message: "raw" },
  value: "350000",
  currency: "VND",
  customer: { contactId: "9", name: "Lan Tran", matchedAs: "chat" },
  orderId: "55",
  externalOrderId: "#1042",
  importId: null,
  ruleId: null,
  flowId: "77",
  createdById: null,
  resendOfId: null,
  isTest: false,
  attempts: 2,
  adId: null,
  occurredAt: new Date(),
  receivedAt: new Date(),
  createdAt: new Date(),
  sentAt: null,
  products: [],
  errorCode: null,
  importRow: null,
  conversationId: "c-5",
  resentAs: [],
  actions: { retry: OPEN, resend: OPEN },
  ...overrides,
})

const flush = async () => {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

describe("Event detail drawer", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.dateTimeCalls.length = 0
    mocks.retry.mockResolvedValue({ data: { success: true, id: "mc_1" } })
    mocks.resend.mockResolvedValue({ data: { success: true, id: "mc_2" } })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = async (
    member = access,
    onClose = vi.fn(),
    onOpenEvent = vi.fn(),
  ) => {
    act(() => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ConversionsAccessProvider access={member}>
            <EventDetailDrawer
              eventId="mc_1"
              onClose={onClose}
              onOpenEvent={onOpenEvent}
            />
          </ConversionsAccessProvider>
        </QueryClientProvider>,
      )
    })
    await flush()
    return { onClose, onOpenEvent }
  }
  const text = () => document.body.textContent ?? ""
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )
  const link = (label: string) =>
    Array.from(document.body.querySelectorAll("a")).find((anchor) =>
      anchor.textContent?.includes(label),
    )

  test("shows what Meta received, the customer, where it came from and the timeline", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(text()).toContain("conversions.events.detail.receivedMeta")
    expect(text()).toContain(
      "metaConversions.fields.eventType.purchase · 350000 VND",
    )
    expect(text()).toContain("Lan Tran")
    expect(text()).toContain("Welcome flow")
    expect(text()).toContain("conversions.events.detail.timeline.attempts")
    expect(link("#1042")?.getAttribute("href")).toBe("/space/ws-1/orders/55")
    expect(link("Welcome flow")?.getAttribute("href")).toBe(
      "/space/ws-1/flows/77",
    )
  })

  test("a failed event gives the plain reason and offers Retry and Send as new event", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(text()).toContain("conversions.events.failure.deliveryFailed")
    expect(button("actions.retry")).toBeDefined()
    expect(button("conversions.events.actions.resend")).toBeDefined()
  })

  test("Retry sends the event again without asking", async () => {
    mocks.getEvent.mockResolvedValue(item())
    await render()

    act(() => {
      button("actions.retry")?.click()
    })
    await flush()

    expect(mocks.retry).toHaveBeenCalledWith("ws-1", { id: "mc_1" })
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "conversions.events.actions.retried",
    )
  })

  test("Send as new event asks first with the warning, then sends one copy and opens it", async () => {
    mocks.getEvent.mockResolvedValue(item({ status: "sent", failure: null }))
    const { onOpenEvent } = await render()

    act(() => {
      button("conversions.events.actions.resend")?.click()
    })
    expect(text()).toContain("conversions.events.actions.resendWarning")
    expect(mocks.resend).not.toHaveBeenCalled()

    act(() => {
      button("conversions.events.actions.resendConfirm")?.click()
    })
    await flush()

    expect(mocks.resend).toHaveBeenCalledTimes(1)
    const [workspaceId, input] = mocks.resend.mock.calls[0] ?? []
    expect(workspaceId).toBe("ws-1")
    expect(input).toMatchObject({ id: "mc_1" })
    expect(typeof input.idempotencyKey).toBe("string")
    expect(onOpenEvent).toHaveBeenCalledWith("mc_2")
  })

  test.each([
    [
      "an outcome-unknown event (Meta may already have it)",
      closed("outcomeUnknown"),
    ],
    ["a sent event", closed("notFailed")],
    ["a policy skip", closed("notFailed")],
    ["an event past its window", closed("tooOld")],
  ])("hides Retry when the server says it is closed (%s)", async (_label, retry) => {
    mocks.getEvent.mockResolvedValue(item({ actions: { retry, resend: OPEN } }))

    await render()

    expect(button("actions.retry")).toBeUndefined()
  })

  test("whether an action is open is the server's answer: the page does not compute it from the event's fields", async () => {
    // Failed, recent and not outcome unknown by every field the old client rule read, yet closed by the server.
    mocks.getEvent.mockResolvedValue(
      item({
        actions: {
          retry: closed("destinationNotConnected"),
          resend: closed("destinationNotConnected"),
        },
      }),
    )

    await render()

    expect(button("actions.retry")).toBeUndefined()
    expect(button("conversions.events.actions.resend")).toBeUndefined()
    expect(text()).toContain("conversions.send.customer.notConnected")
  })

  test("a closed action that only does not apply says nothing, one with a fix says why once", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        status: "sent",
        failure: null,
        actions: { retry: closed("notFailed"), resend: closed("testEvent") },
      }),
    )
    await render()
    expect(text()).not.toContain("conversions.events.actions.refusals")

    act(() => {
      root.unmount()
    })
    root = createRoot(container)
    mocks.getEvent.mockResolvedValue(
      item({
        actions: { retry: closed("tooOld"), resend: closed("tooOld") },
      }),
    )
    await render()
    expect(
      text().split("conversions.events.actions.refusals.tooOld"),
    ).toHaveLength(2)
  })

  test("an event already resent as a copy hides Retry, says why once and still links to the copy", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        resentAs: ["mc_8"],
        actions: { retry: closed("resentAsCopy"), resend: OPEN },
      }),
    )
    const { onOpenEvent } = await render()

    expect(button("actions.retry")).toBeUndefined()
    expect(button("conversions.events.actions.resend")).toBeDefined()
    expect(
      text().split("conversions.events.actions.refusals.resentAsCopy"),
    ).toHaveLength(2)
    act(() => {
      button(
        'conversions.events.detail.timeline.resentAs:{"id":"mc_8"}',
      )?.click()
    })
    expect(onOpenEvent).toHaveBeenCalledWith("mc_8")
  })

  test("a retry the server refuses is told in the member's language, not as the server's text", async () => {
    mocks.getEvent.mockResolvedValue(item())
    mocks.retry.mockResolvedValue({
      data: { success: false, refusal: "stillSending" },
    })
    await render()

    act(() => {
      button("actions.retry")?.click()
    })
    await flush()

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.events.actions.refusals.stillSending",
    )
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  test("a resend the server refuses closes the confirmation and says why", async () => {
    mocks.getEvent.mockResolvedValue(item({ status: "sent", failure: null }))
    mocks.resend.mockResolvedValue({
      data: { success: false, refusal: "orderEventSentAgain" },
    })
    await render()

    act(() => {
      button("conversions.events.actions.resend")?.click()
    })
    act(() => {
      button("conversions.events.actions.resendConfirm")?.click()
    })
    await flush()

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.events.actions.refusals.orderEventSentAgain",
    )
  })

  test("a resend whose answer was lost keeps its key through a rate-limit refusal until it succeeds; the next resend gets a new one", async () => {
    mocks.getEvent.mockResolvedValue(item({ status: "sent", failure: null }))
    mocks.resend
      .mockResolvedValueOnce({ serverError: "lost" })
      .mockResolvedValueOnce({
        data: { success: false, refusal: "rateLimited" },
      })
      .mockResolvedValueOnce({ data: { success: true, id: "mc_2" } })
      .mockResolvedValueOnce({ data: { success: true, id: "mc_3" } })
    await render()
    const resendOnce = async () => {
      act(() => {
        button("conversions.events.actions.resend")?.click()
      })
      act(() => {
        button("conversions.events.actions.resendConfirm")?.click()
      })
      await flush()
    }

    await resendOnce()
    await resendOnce()
    await resendOnce()
    await resendOnce()

    const keys = mocks.resend.mock.calls.map(
      ([, input]) => input.idempotencyKey,
    )
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).toBe(keys[0])
    expect(keys[3]).not.toBe(keys[2])
  })

  test("an action that fails unexpectedly says so generically", async () => {
    mocks.getEvent.mockResolvedValue(item())
    mocks.retry.mockResolvedValue({ serverError: "Some English" })
    await render()

    act(() => {
      button("actions.retry")?.click()
    })
    await flush()

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.error.actionFailed",
    )
  })

  test("an event that needs the connection back points at Reconnect on its destination", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        status: "skipped",
        failure: { code: "notConnected", message: "m" },
      }),
    )

    await render({ ...access, isSuperAdmin: true })

    expect(link("conversions.fix.reconnect")?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A1&step=connect",
    )
  })

  test("a test event shows the local totals notice and points at test mode", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        isTest: true,
        status: "sent",
        failure: null,
        actions: { retry: closed("notFailed"), resend: closed("testEvent") },
      }),
    )

    await render()

    expect(text()).toContain("conversions.events.detail.testNotice")
    expect(
      link("conversions.events.detail.checkTestMode")?.getAttribute("href"),
    ).toBe(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A1",
    )
    expect(button("conversions.events.actions.resend")).toBeUndefined()
  })

  test("a Google event is read-only with Google's wording", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        id: "ga_1",
        platform: "google",
        event: "googleConversion",
        status: "processing",
        failure: null,
        destination: {
          key: "googleAds:1",
          kind: "googleAdsAccount",
          name: "Ads",
        },
        actions: {
          retry: closed("notMetaEvent"),
          resend: closed("notMetaEvent"),
        },
      }),
    )

    await render()

    expect(text()).toContain("conversions.events.detail.receivedGoogle")
    expect(text()).toContain("conversions.events.googleStatus.processing")
    expect(button("actions.retry")).toBeUndefined()
    expect(button("conversions.events.actions.resend")).toBeUndefined()
  })

  test("a member without the permission sees the actions disabled with the reason", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render({ ...access, canSend: false })
    expect(button("actions.retry")?.disabled).toBe(true)
    expect(text()).toContain("conversions.disabled.noPermission")
  })

  test("a resend links back to the event it copies", async () => {
    mocks.getEvent.mockResolvedValue(item({ resendOfId: "mc_0" }))
    const { onOpenEvent } = await render()

    act(() => {
      button("conversions.events.detail.timeline.resentFrom")?.click()
    })

    expect(onOpenEvent).toHaveBeenCalledWith("mc_0")
  })

  test("a resend lists every copy it made, each opening that event", async () => {
    mocks.getEvent.mockResolvedValue(item({ resentAs: ["mc_8", "mc_9"] }))
    const { onOpenEvent } = await render()

    act(() => {
      button(
        'conversions.events.detail.timeline.resentAs:{"id":"mc_9"}',
      )?.click()
    })

    expect(onOpenEvent).toHaveBeenCalledWith("mc_9")
    expect(
      button('conversions.events.detail.timeline.resentAs:{"id":"mc_8"}'),
    ).toBeDefined()
  })

  test("the customer's name opens their conversation in the Inbox", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(link("Lan Tran")?.getAttribute("href")).toBe(
      "/space/ws-1/inbox?conversationId=c-5",
    )
  })

  test("a customer who never chatted is a name, not a link", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        conversationId: null,
        customer: { contactId: null, name: null, matchedAs: "inStore" },
      }),
    )

    await render()

    expect(link("conversions.events.inStoreCustomer")).toBeUndefined()
    expect(text()).toContain("conversions.events.inStoreCustomer")
  })

  test("the order lines Meta received are listed with their price in the event's currency", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        products: [{ id: "SKU-1", quantity: 2, itemPrice: 175_000 }],
      }),
    )

    await render()

    expect(text()).toContain("conversions.events.detail.products")
    expect(text()).toContain(
      'conversions.events.detail.productLine:{"id":"SKU-1","quantity":2,"price":"175000 VND"}',
    )
  })

  test("two lines with the same product id are both listed", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        products: [
          { id: "SKU-1", quantity: 1, itemPrice: 100 },
          { id: "SKU-1", quantity: 3, itemPrice: 90 },
        ],
      }),
    )

    await render()

    expect(
      text().split('conversions.events.detail.productLine:{"id":"SKU-1"'),
    ).toHaveLength(3)
  })

  test("without the ecommerce permission the order is named but not linked", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render({ ...access, canUseOrders: false })

    expect(link("#1042")).toBeUndefined()
    expect(text()).toContain("#1042")
  })

  test("without the ecommerce permission an order with no outside id shows no order row", async () => {
    mocks.getEvent.mockResolvedValue(item({ externalOrderId: null }))

    await render({ ...access, canUseOrders: false })

    expect(text()).not.toContain("conversions.events.detail.openOrder")
    expect(text()).not.toContain("conversions.events.detail.order")
  })

  test("the matching kind is shown once, under the customer", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(text().split("conversions.events.detail.matchedAs")).toHaveLength(2)
  })

  test.each([
    ["chat", "conversions.events.detail.matchedByChat"],
    ["inStore", "conversions.events.detail.matchedByInStore"],
  ] as const)("a customer matched from %s reads as the way it was matched", async (matchedAs, label) => {
    mocks.getEvent.mockResolvedValue(
      item({ customer: { contactId: null, name: "Lan Tran", matchedAs } }),
    )

    await render()

    expect(text()).toContain(label)
  })

  test("the subtitle names the destination instead of repeating the title", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(
      document.body.querySelector('[data-slot="sheet-description"]')
        ?.textContent,
    ).toBe("conversions.kind.messenger · Shop A")
  })

  test("an event from an import file says which row it came from", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        flowId: null,
        importId: "4",
        importRow: 12,
        source: "import",
        sourceLabel: "sales.csv",
      }),
    )

    await render()

    expect(text()).toContain(
      'sales.csv · conversions.events.detail.importRow:{"row":12}',
    )
  })

  test("the timeline starts at the time the event was created, not when its outcome was recorded", async () => {
    mocks.getEvent.mockResolvedValue(
      item({
        createdAt: new Date("2026-12-01T00:00:00Z"),
        receivedAt: new Date("2026-12-04T00:00:00Z"),
      }),
    )

    await render()

    expect(text()).toContain("conversions.events.detail.timeline.created")
    expect(mocks.dateTimeCalls).toContainEqual(new Date("2026-12-01T00:00:00Z"))
    expect(mocks.dateTimeCalls).not.toContainEqual(
      new Date("2026-12-04T00:00:00Z"),
    )
  })

  test("the stored error is in the technical details, only when there is one", async () => {
    mocks.getEvent.mockResolvedValue(
      item({ errorCode: "(#100) Invalid parameter" }),
    )
    await render()
    act(() => {
      button("conversions.drawer.technical.title")?.click()
    })
    expect(text()).toContain("(#100) Invalid parameter")

    act(() => {
      root.unmount()
    })
    root = createRoot(container)
    mocks.getEvent.mockResolvedValue(item())
    await render()
    act(() => {
      button("conversions.drawer.technical.title")?.click()
    })
    expect(text()).not.toContain(
      "conversions.events.detail.technical.errorCode",
    )
  })

  test.each([
    [2, true],
    [0, false],
  ])("the attempts (%i) are in the technical details only when there was one", async (attempts, shown) => {
    mocks.getEvent.mockResolvedValue(item({ attempts }))
    await render()
    act(() => {
      button("conversions.drawer.technical.title")?.click()
    })

    expect(
      text().includes("conversions.events.detail.technical.attempts"),
    ).toBe(shown)
  })

  test("technical details are collapsed and hold the ids support asks for", async () => {
    mocks.getEvent.mockResolvedValue(item())

    await render()

    expect(button("conversions.drawer.technical.title")).toBeDefined()
    expect(text()).not.toContain("meta:messenger:1")
  })

  test("an event that does not exist closes the drawer without retrying", async () => {
    mocks.getEvent.mockRejectedValue(
      new ORPCError("eventNotFound", { status: 404 }),
    )

    const { onClose } = await render()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mocks.getEvent).toHaveBeenCalledTimes(1)
  })
})
