// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Target = {
  key: string | null
  destination: { name: string; channel: string; setup: unknown } | null
  block:
    | "noConversation"
    | "loadFailed"
    | "noClickId"
    | "channelUnsupported"
    | "otherDestination"
    | "notConnected"
    | null
  isChecking: boolean
  retry: () => void
}

const mocks = vi.hoisted(() => ({
  target: {
    key: "meta:messenger:1",
    destination: {
      name: "Shop A",
      channel: "messenger",
      platform: "meta",
      setup: {
        classification: "ready",
        stage: null,
        steps: [
          {
            key: "connect",
            status: "done",
            required: true,
            reasonCode: null,
            fixAction: null,
          },
        ],
      },
    },
    block: null,
    isChecking: false,
    retry: vi.fn(),
  } as unknown as Target,
  lastTargetArgs: [] as unknown[],
  orders: {
    value: {
      isPending: false,
      isError: false,
      refetch: vi.fn(),
      data: { data: [] as unknown[] },
    },
  },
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
    dateTime: () => "when",
  }),
}))
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/hooks/use-send-destination", () => ({
  useSendDestination: (...args: unknown[]) => {
    mocks.lastTargetArgs = args
    return mocks.target
  },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useContactOrders: () => mocks.orders.value,
}))
vi.mock("@/features/contacts/components/contact-search-combobox", () => ({
  ContactSearchCombobox: ({
    onSelect,
    renderDetail,
  }: {
    onSelect: (contact: { id: string; name: string }) => void
    renderDetail: (contact: unknown) => ReactNode
  }) => (
    <>
      <button
        data-testid="pick-contact"
        onClick={() => onSelect({ id: "9", name: "Lan Tran" })}
        type="button"
      >
        pick
      </button>
      <span data-testid="contact-detail">
        {renderDetail({
          id: "9",
          name: "Lan Tran",
          latestChat: { channel: "messenger", inboxName: "Shop A" },
          phoneNumber: "+84•••4567",
          email: null,
        })}
      </span>
    </>
  ),
}))
vi.mock("@/features/conversions/components/destination-select", () => ({
  DestinationSelect: ({
    onChange,
  }: {
    onChange: (destinationKey: string) => void
  }) => (
    <button
      data-testid="pick-destination"
      onClick={() => onChange("meta:messenger:1")}
      type="button"
    >
      destination
    </button>
  ),
}))
vi.mock("@/features/conversions/components/send-event-review-step", () => ({
  SendEventReviewStep: ({
    draft,
    destinationKey,
    submissionKey,
    onBack,
  }: {
    draft: { event: string }
    destinationKey: string
    submissionKey: string
    onBack: () => void
  }) => (
    <div
      data-destination-key={destinationKey}
      data-draft={JSON.stringify(draft)}
      data-submission-key={submissionKey}
      data-testid="review"
    >
      <span data-testid="review-event">{draft.event}</span>
      <button onClick={onBack} type="button">
        actions.back
      </button>
    </div>
  ),
}))
vi.mock("@/features/meta-conversions/components/currency-select", () => ({
  CurrencySelect: ({
    onValueChange,
    value,
    placeholder,
  }: {
    onValueChange: (currency: string) => void
    value: string
    placeholder?: string
  }) => (
    <button
      data-placeholder={placeholder}
      data-testid="currency"
      onClick={() => onValueChange("USD")}
      type="button"
    >
      {value || placeholder}
    </button>
  ),
}))

const { SendEventDialog } = await import(
  "@/features/conversions/components/send-event-dialog"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess({
  defaultCurrency: { chat: "VND", inStore: "EUR" },
})
const readyTarget = mocks.target

describe("Send event dialog", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    mocks.target = readyTarget
    mocks.orders.value = {
      isPending: false,
      isError: false,
      refetch: vi.fn(),
      data: { data: [] },
    }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (member = access, destinationKey?: string) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={member}>
          <SendEventDialog destinationKey={destinationKey} onClose={vi.fn()} />
        </ConversionsAccessProvider>,
      )
    })
  }
  const body = () => document.body
  const text = () => body().textContent ?? ""
  const button = (label: string) =>
    Array.from(body().querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    )
  const byId = (id: string) =>
    body().querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const click = (element: Element | null | undefined) =>
    act(() => {
      ;(element as HTMLElement | null)?.click()
    })
  const type = (input: HTMLInputElement | null, value: string) =>
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set
      setValue?.call(input, value)
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const inputByLabel = (label: string) => {
    const field = Array.from(body().querySelectorAll("label")).find(
      (candidate) => candidate.textContent === label,
    )
    return field
      ? (document.getElementById(field.htmlFor) as HTMLInputElement | null)
      : null
  }
  const next = () => button("actions.next")

  test("opens on step 1 of 3 with the chatted customer picker", () => {
    render()

    expect(text()).toContain("conversions.events.sendEvent")
    expect(text()).toContain('"step":1')
    expect(byId("pick-contact")).not.toBeNull()
    expect(next()?.disabled).toBe(true)
  })

  test("picking a customer whose destination can send lets the seller go on to what happened", () => {
    render()

    click(byId("pick-contact"))
    expect(text()).toContain("Lan Tran")
    expect(text()).toContain("Shop A")
    expect(next()?.disabled).toBe(false)

    click(next())
    expect(text()).toContain('"step":2')
    // A chatted customer takes the whole catalog and no free name.
    const chips = Array.from(
      body().querySelectorAll(
        '[aria-label="conversions.events.columns.event"] button',
      ),
    ).map((chip) => chip.textContent)
    expect(chips).toEqual([
      "metaConversions.fields.eventType.purchase",
      "metaConversions.fields.eventType.lead",
      "metaConversions.fields.eventType.orderCreated",
      "metaConversions.fields.eventType.orderShipped",
      "metaConversions.fields.eventType.orderDelivered",
      "metaConversions.fields.eventType.orderCanceled",
      "metaConversions.fields.eventType.orderReturned",
    ])
  })

  test("customers of the same name are told apart by where they chat and the phone the member may see", () => {
    render()

    expect(byId("contact-detail")?.textContent).toBe(
      "fields.messenger.label · Shop A · +84•••4567",
    )
  })

  test("the destination reads as ready to send, not as a setup stage", () => {
    render()
    click(byId("pick-contact"))

    expect(text()).toContain("conversions.send.customer.destinationReady")
    expect(text()).not.toContain("conversions.status.")
    expect(text()).not.toContain("conversions.outcome.")
  })

  test("a destination that cannot send does not claim to be ready", () => {
    mocks.target = {
      ...readyTarget,
      block: "notConnected",
    } as unknown as Target
    render()
    click(byId("pick-contact"))

    expect(text()).not.toContain("conversions.send.customer.destinationReady")
  })

  test("Back returns to the previous step with the choices kept", () => {
    render()
    click(byId("pick-contact"))
    click(next())

    click(button("actions.back"))

    expect(text()).toContain('"step":1')
    expect(text()).toContain("Lan Tran")
  })

  const submissionKey = () => byId("review")?.dataset.submissionKey
  const reachReview = () => {
    click(byId("pick-contact"))
    click(next())
    type(inputByLabel("conversions.events.detail.value"), "350000")
    click(next())
  }

  test("Review, Back and Next again keeps the submission key, so a retry of an unchanged event is one send", () => {
    render()
    reachReview()
    const first = submissionKey()

    click(button("actions.back"))
    click(next())

    expect(first).toBeTruthy()
    expect(submissionKey()).toBe(first)
  })

  test("changing the event on the way back gives it a new submission key", () => {
    render()
    reachReview()
    const first = submissionKey()

    click(button("actions.back"))
    click(
      Array.from(
        body().querySelectorAll(
          '[aria-label="conversions.events.columns.event"] button',
        ),
      ).find((chip) => chip.textContent?.includes("eventType.lead")),
    )
    click(next())

    expect(submissionKey()).not.toBe(first)
  })

  test("editing the event and reverting it keeps the first submission key", () => {
    render()
    reachReview()
    const first = submissionKey()
    const chip = (event: string) =>
      Array.from(
        body().querySelectorAll(
          '[aria-label="conversions.events.columns.event"] button',
        ),
      ).find((candidate) =>
        candidate.textContent?.includes(`eventType.${event}`),
      )

    click(button("actions.back"))
    click(chip("lead"))
    click(chip("purchase"))
    click(next())

    expect(submissionKey()).toBe(first)
  })

  test("changing the customer clears their order, value and time, and gives a new key", () => {
    mocks.orders.value = {
      ...mocks.orders.value,
      data: {
        data: [
          {
            id: "o1",
            number: 7,
            total: 5,
            currency: "VND",
            createdAt: "2026-01-01",
          },
        ],
      },
    }
    render()
    click(byId("pick-contact"))
    click(next())
    click(button("#7"))
    click(next())
    const first = submissionKey()
    expect(JSON.parse(byId("review")?.dataset.draft ?? "{}").orderNumber).toBe(
      7,
    )

    click(button("actions.back"))
    click(button("actions.back"))
    click(button("conversions.wizard.test.changeContact"))
    click(byId("pick-contact"))
    click(next())
    expect(inputByLabel("conversions.events.detail.value")?.value).toBe("")
    type(inputByLabel("conversions.events.detail.value"), "10")
    click(next())

    expect(
      JSON.parse(byId("review")?.dataset.draft ?? "{}").orderNumber,
    ).toBeNull()
    expect(submissionKey()).not.toBe(first)
  })

  test.each([
    ["noConversation", "conversions.send.customer.noConversation"],
    ["loadFailed", "conversions.send.customer.loadFailed"],
    ["noClickId", "conversions.send.refusals.noClickId"],
    ["channelUnsupported", "conversions.send.refusals.channelUnsupported"],
    ["otherDestination", "conversions.send.customer.otherDestination"],
    ["notConnected", "conversions.send.customer.notConnected"],
  ] as const)("a customer that cannot be reported (%s) says why and cannot go on", (block, message) => {
    mocks.target = { ...readyTarget, block } as unknown as Target
    render()
    click(byId("pick-contact"))

    expect(text()).toContain(message)
    expect(next()?.disabled).toBe(true)
  })

  test("a customer on another destination than the locked one is told so without any destination to show", () => {
    mocks.target = {
      ...readyTarget,
      block: "otherDestination",
      destination: null,
    } as unknown as Target
    render()
    click(byId("pick-contact"))

    expect(text()).toContain("conversions.send.customer.otherDestination")
    expect(next()?.disabled).toBe(true)
  })

  test("a customer whose conversation could not be read can try again, and is not told they never chatted", () => {
    mocks.target = {
      ...readyTarget,
      block: "loadFailed",
      retry: vi.fn(),
    } as unknown as Target
    render()
    click(byId("pick-contact"))

    expect(text()).not.toContain("conversions.send.customer.noConversation")
    click(button("actions.retry"))
    expect(mocks.target.retry).toHaveBeenCalledTimes(1)
  })

  test("a destination that is not connected offers to connect it", () => {
    mocks.target = {
      ...readyTarget,
      block: "notConnected",
    } as unknown as Target
    render()
    click(byId("pick-contact"))

    const connect = Array.from(body().querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "actions.connect",
    )
    expect(connect?.getAttribute("href")).toBe(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3A1&step=connect",
    )
  })

  test("while the destination is being checked nothing but a skeleton shows", () => {
    mocks.target = { ...readyTarget, isChecking: true } as unknown as Target
    render()
    click(byId("pick-contact"))

    expect(body().querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(next()?.disabled).toBe(true)
  })

  test("a member limited to some contacts who cannot search them is told so", () => {
    render({ ...access, canSearchContacts: false })

    expect(byId("pick-contact")).toBeNull()
    expect(text()).toContain("conversions.wizard.test.noContactAccess")
  })

  test("an in-store sale asks for a destination and a phone or email (hashed), nothing else", () => {
    render()
    click(button("conversions.events.matchedInStore"))

    expect(byId("pick-destination")).not.toBeNull()
    expect(text()).toContain("conversions.send.customer.hashed")
    click(byId("pick-destination"))
    expect(next()?.disabled).toBe(true)

    type(inputByLabel("conversions.send.customer.phone"), "0901234567")
    expect(next()?.disabled).toBe(false)
  })

  test("opened from a destination, the destination is locked and not asked for", () => {
    render(access, "meta:messenger:7")
    click(button("conversions.events.matchedInStore"))

    expect(byId("pick-destination")).toBeNull()
    expect(mocks.lastTargetArgs[1]).toBe("meta:messenger:7")
  })

  test("an in-store sale offers Purchase, Lead and Other, and a time within the 62 day window", () => {
    render()
    click(button("conversions.events.matchedInStore"))
    click(byId("pick-destination"))
    type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    click(next())

    const chips = Array.from(
      body().querySelectorAll(
        '[aria-label="conversions.events.columns.event"] button',
      ),
    ).map((chip) => chip.textContent)
    expect(chips).toEqual([
      "metaConversions.fields.eventType.purchase",
      "metaConversions.fields.eventType.lead",
      "conversions.send.what.other",
    ])
    const when = inputByLabel("conversions.send.what.when")
    expect(when?.type).toBe("datetime-local")
    expect(when?.min).not.toBe("")
    expect(text()).toContain("conversions.send.what.whenHelp")
  })

  test.each([
    ["chat", "conversions.send.customer.chat"],
    ["inStore", "conversions.events.matchedInStore"],
  ] as const)("the details for Meta name a %s sale in the seller's words, not Meta's action source", (kind, label) => {
    render()
    if (kind === "inStore") {
      click(button("conversions.events.matchedInStore"))
      click(byId("pick-destination"))
      type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    } else {
      click(byId("pick-contact"))
    }
    click(next())
    click(button("conversions.send.what.moreDetails"))

    expect(text()).toContain(`"source":"${label}"`)
  })

  test("a chatted customer's event has a time too, inside the shorter chat window", () => {
    render()
    click(byId("pick-contact"))
    click(next())

    const when = inputByLabel("conversions.send.what.when")
    expect(when?.type).toBe("datetime-local")
    expect(text()).toContain("conversions.send.what.chatWindow")
    const minDay = new Date(when?.min ?? "").getTime()
    const maxDay = new Date(when?.max ?? "").getTime()
    expect(Math.round((maxDay - minDay) / (24 * 60 * 60 * 1000))).toBe(7)
  })

  test("the value is a number field and the currency a list, so neither can be a malformed code or text", () => {
    render()
    click(byId("pick-contact"))
    click(next())

    expect(inputByLabel("conversions.events.detail.value")?.type).toBe("number")
    type(inputByLabel("conversions.events.detail.value"), "350000")
    click(byId("currency"))
    click(next())

    expect(
      JSON.parse(byId("review")?.getAttribute("data-draft") ?? "{}"),
    ).toMatchObject({ value: "350000", currency: "USD" })
  })

  test("the currency starts as the workspace's own and is sent with the event", () => {
    render()
    click(byId("pick-contact"))
    click(next())

    expect(byId("currency")?.textContent).toBe("VND")
    type(inputByLabel("conversions.events.detail.value"), "350000")
    click(next())
    expect(
      JSON.parse(byId("review")?.getAttribute("data-draft") ?? "{}"),
    ).toMatchObject({ currency: "VND" })
  })

  test("an in-store sale starts in the store currency, the one the server uses for that route", () => {
    render()
    click(button("conversions.events.matchedInStore"))
    click(byId("pick-destination"))
    type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    click(next())
    type(inputByLabel("conversions.events.detail.value"), "350000")

    expect(byId("currency")?.textContent).toBe("EUR")
    click(next())
    expect(
      JSON.parse(byId("review")?.getAttribute("data-draft") ?? "{}"),
    ).toMatchObject({ currency: "EUR" })
  })

  test.each([
    "1,5",
    "0",
    "-4",
  ])("a value of %j cannot go to the review", (value) => {
    render()
    click(byId("pick-contact"))
    click(next())

    type(inputByLabel("conversions.events.detail.value"), value)

    expect(next()?.disabled).toBe(true)
  })

  test("the review is told the destination the first step showed", () => {
    render()
    click(byId("pick-contact"))
    click(next())
    type(inputByLabel("conversions.events.detail.value"), "10")
    click(next())

    expect(byId("review")?.getAttribute("data-destination-key")).toBe(
      "meta:messenger:1",
    )
  })

  test("an in-store sale can name one of the workspace's orders, but only for a member who may read orders", () => {
    render()
    click(button("conversions.events.matchedInStore"))
    click(byId("pick-destination"))
    type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    click(next())

    type(inputByLabel("conversions.send.what.orderNumber"), "1042")

    expect(text()).toContain("conversions.send.what.fromOrder")
    expect(inputByLabel("conversions.events.detail.value")).toBeNull()
    expect(next()?.disabled).toBe(false)
    click(next())
    expect(
      JSON.parse(byId("review")?.getAttribute("data-draft") ?? "{}"),
    ).toMatchObject({ orderNumber: 1042 })

    act(() => {
      root.unmount()
    })
    root = createRoot(container)
    render({ ...access, canUseOrders: false })
    click(button("conversions.events.matchedInStore"))
    click(byId("pick-destination"))
    type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    click(next())
    expect(inputByLabel("conversions.send.what.orderNumber")).toBeNull()
  })

  test("a member who may not read orders is not offered the order picker, and no orders are asked for in an error", () => {
    mocks.orders.value = {
      isPending: false,
      isError: true,
      refetch: vi.fn(),
      data: { data: [] },
    }
    render({ ...access, canUseOrders: false })
    click(byId("pick-contact"))
    click(next())

    expect(text()).not.toContain("conversions.send.what.ordersFailed")
    expect(text()).not.toContain("conversions.send.what.pickOrder")
  })

  test("orders that failed to load say so and can be reloaded, instead of silently hiding the picker", () => {
    const refetch = vi.fn()
    mocks.orders.value = {
      isPending: false,
      isError: true,
      refetch,
      data: { data: [] },
    }
    render()
    click(byId("pick-contact"))
    click(next())

    expect(text()).toContain("conversions.send.what.ordersFailed")
    click(button("actions.retry"))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  test("a purchase needs a value or an order before the review", () => {
    render()
    click(byId("pick-contact"))
    click(next())

    expect(next()?.disabled).toBe(true)
    type(inputByLabel("conversions.events.detail.value"), "350000")
    expect(next()?.disabled).toBe(false)
  })

  test("picking one of the customer's orders replaces the typed value", () => {
    mocks.orders.value = {
      isPending: false,
      isError: false,
      refetch: vi.fn(),
      data: {
        data: [
          {
            id: "o1",
            number: 12,
            status: "paid",
            total: 350_000,
            currency: "VND",
            createdAt: new Date(),
            itemCount: 2,
          },
        ],
      },
    }
    render()
    click(byId("pick-contact"))
    click(next())

    click(button("#12"))

    expect(text()).toContain("conversions.send.what.fromOrder")
    expect(inputByLabel("conversions.events.detail.value")).toBeNull()
    expect(next()?.disabled).toBe(false)
  })

  test("a lead from a chat asks for the customer's phone or email", () => {
    render()
    click(byId("pick-contact"))
    click(next())
    click(button("metaConversions.fields.eventType.lead"))

    expect(next()?.disabled).toBe(true)
    type(inputByLabel("conversions.send.customer.email"), "a@b.co")
    expect(next()?.disabled).toBe(false)
  })

  test("Other needs a name, and reaching the review shows the review step", () => {
    render()
    click(button("conversions.events.matchedInStore"))
    click(byId("pick-destination"))
    type(inputByLabel("conversions.send.customer.phone"), "0912345678")
    click(next())
    click(button("conversions.send.what.other"))

    expect(next()?.disabled).toBe(true)
    type(inputByLabel("conversions.send.what.customName"), "Showroom visit")
    click(next())

    expect(byId("review-event")?.textContent).toBe("custom")
    // The last step ends with Close, not Next.
    expect(next()).toBeUndefined()
  })

  test("a member without the permission cannot go on and is told why", () => {
    render({ ...access, canSend: false })
    click(byId("pick-contact"))
    expect(next()?.disabled).toBe(true)
    expect(text()).toContain("conversions.disabled.noPermission")
  })
})
