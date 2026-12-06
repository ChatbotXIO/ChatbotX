// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  onBack: vi.fn(),
  onClose: vi.fn(),
  send: {
    value: undefined as unknown as {
      readiness: unknown
      outcome: unknown
      isPending: boolean
      check: () => void
      send: () => void
      sendTest: (code: string) => void
    },
  },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    number: (value: number, options?: { currency?: string }) =>
      options?.currency ? `${value} ${options.currency}` : String(value),
    dateTime: () => "when",
  }),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/features/conversions/hooks/use-send-event", () => ({
  useSendEvent: () => mocks.send.value,
}))

const { SendEventReviewStep } = await import(
  "@/features/conversions/components/send-event-review-step"
)
const { emptyDraft } = await import("@/features/conversions/lib/send-event")
type SendEventDraft = ReturnType<typeof emptyDraft>

const destination = { name: "Shop A", destinationKey: "meta:messenger:1" }
const draft = {
  ...emptyDraft(null),
  contact: { id: "9", name: "Lan Tran" },
  value: "350000",
  currency: "VND",
}

const sendApi = (overrides: Partial<typeof mocks.send.value> = {}) => ({
  readiness: { state: "ready" },
  outcome: null,
  isPending: false,
  check: vi.fn(),
  send: vi.fn(),
  sendTest: vi.fn(),
  ...overrides,
})

describe("Send event review step", () => {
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

  const render = (api = sendApi(), value: SendEventDraft = draft) => {
    mocks.send.value = api
    act(() => {
      root.render(
        <SendEventReviewStep
          destination={destination as never}
          destinationKey="meta:messenger:1"
          draft={value}
          onBack={mocks.onBack}
          onClose={mocks.onClose}
          submissionKey="submission-1"
        />,
      )
    })
    return api
  }
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent === label,
    )
  const type = (value: string) =>
    act(() => {
      const input = container.querySelector<HTMLInputElement>("input")
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value)
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })

  test("summarises what Meta will receive and checks that it can be sent as soon as it opens", () => {
    const api = render()

    expect(container.textContent).toContain("Lan Tran")
    expect(container.textContent).toContain("Shop A")
    expect(container.textContent).toContain("350000 VND")
    expect(api.check).toHaveBeenCalledTimes(1)
  })

  test("while the check runs it says so, and Send waits", () => {
    render(sendApi({ readiness: { state: "checking" } }))

    expect(container.textContent).toContain("conversions.send.review.checking")
    expect(button("actions.send")?.disabled).toBe(true)
  })

  test("a send that cannot go out lists why, offers Check again and keeps Send disabled", () => {
    const api = render(
      sendApi({
        readiness: {
          state: "notReady",
          issues: ["destinationNotConnected", "noClickId"],
        },
      }),
    )

    expect(container.textContent).toContain(
      "conversions.send.customer.notConnected",
    )
    expect(container.textContent).toContain(
      "conversions.send.refusals.noClickId",
    )
    expect(button("actions.send")?.disabled).toBe(true)
    act(() => {
      button("conversions.send.review.checkAgain")?.click()
    })
    expect(api.check).toHaveBeenCalledTimes(2)
  })

  test("Send is enabled once it is ready and sends once", () => {
    const api = render()

    expect(button("actions.send")?.disabled).toBe(false)
    act(() => {
      button("actions.send")?.click()
    })
    expect(api.send).toHaveBeenCalledTimes(1)
  })

  test("a double submit is not possible while the send is running", () => {
    render(sendApi({ isPending: true }))

    expect(button("actions.send")?.disabled).toBe(true)
  })

  test.each([
    [{ kind: "sent" }, "conversions.send.result.sent"],
    [{ kind: "queued", eventId: null }, "conversions.send.result.queued"],
    [{ kind: "replayed" }, "conversions.send.result.replayed"],
    [{ kind: "alreadySent" }, "conversions.send.result.alreadySent"],
    [
      { kind: "didNotGoOut", reason: "deliveryFailed" },
      "conversions.events.failure.deliveryFailed",
    ],
  ])("a settled event can no longer be sent, only closed: %j", (outcome, message) => {
    render(sendApi({ outcome }))

    expect(button("actions.send")).toBeUndefined()
    expect(button("conversions.send.review.sendTest")?.disabled).toBe(true)
    expect(container.textContent).toContain(message)
    act(() => {
      button("conversions.send.close")?.click()
    })
    expect(mocks.onClose).toHaveBeenCalledTimes(1)
  })

  test("Back sits in the footer next to Send and returns to the step before", () => {
    render()

    act(() => {
      button("actions.back")?.click()
    })
    expect(mocks.onBack).toHaveBeenCalledTimes(1)
  })

  test("a refused send can be tried again, since nothing was sent", () => {
    render(sendApi({ outcome: { kind: "refused", refusal: "rateLimited" } }))

    expect(button("actions.send")?.disabled).toBe(false)
    expect(container.textContent).toContain(
      "conversions.send.refusals.rateLimited",
    )
  })

  test("a queued in-store event links to its event", () => {
    render(sendApi({ outcome: { kind: "queued", eventId: "mc_41" } }))

    const link = Array.from(container.querySelectorAll("a")).find(
      (candidate) =>
        candidate.textContent === "conversions.send.result.viewEvent",
    )
    expect(link?.getAttribute("href")).toContain("event=mc_41")
  })

  test("a test needs a valid per-request test code and never sends live", () => {
    const api = render()

    expect(button("conversions.send.review.sendTest")?.disabled).toBe(true)
    type("not a code!")
    expect(button("conversions.send.review.sendTest")?.disabled).toBe(true)
    type("TEST12345")
    expect(button("conversions.send.review.sendTest")?.disabled).toBe(false)
    act(() => {
      button("conversions.send.review.sendTest")?.click()
    })
    expect(api.sendTest).toHaveBeenCalledWith("TEST12345")
    expect(api.send).not.toHaveBeenCalled()
  })

  test("a sent test leaves Send available, since nothing live went out", () => {
    render(sendApi({ outcome: { kind: "testSent" } }))

    expect(container.textContent).toContain("conversions.send.result.testSent")
    expect(button("actions.send")?.disabled).toBe(false)
  })

  test("an event that was already sent is reported calmly, not as an error", () => {
    render(sendApi({ outcome: { kind: "replayed" } }))

    expect(container.textContent).toContain("conversions.send.result.replayed")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  test.each([
    [{ kind: "alreadySent" }, "conversions.send.result.alreadySent"],
    [
      { kind: "didNotGoOut", reason: "noClickId" },
      "conversions.events.failure.noClickId",
    ],
    [
      { kind: "refused", refusal: "orderNotFound" },
      "conversions.send.refusals.orderNotFound",
    ],
  ])("tells how it ended: %j", (outcome, message) => {
    render(sendApi({ outcome }))

    expect(container.textContent).toContain(message)
    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })

  test("an in-store sale shows the phone and email masked, and when it will be reported", () => {
    render(sendApi(), {
      ...emptyDraft(null),
      kind: "inStore",
      phone: "+84901234567",
      email: "lan.tran@example.com",
      value: "100",
    })

    expect(container.textContent).toContain("4567")
    expect(container.textContent).not.toContain("+84901234567")
    expect(container.textContent).toContain("l•••@example.com")
    expect(container.textContent).not.toContain("lan.tran")
    expect(container.textContent).toContain("conversions.send.review.whenNow")
  })

  test("a chatted order without a typed time is reported when the order reached its status", () => {
    render(sendApi(), { ...draft, orderNumber: 12 })

    expect(container.textContent).toContain(
      "conversions.send.review.whenFromOrder",
    )
  })

  test("a customer without a name in an in-store sale is named as such", () => {
    render(sendApi(), {
      ...emptyDraft(null),
      kind: "inStore",
      value: "100",
    })

    expect(container.textContent).toContain(
      "conversions.events.inStoreCustomer",
    )
  })
})
