import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  act,
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
} from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ManualCapiSignalPopover } from "@/features/meta-conversions/components/manual-capi-signal-popover"

const mocks = vi.hoisted(() => ({
  signalState: vi.fn(),
  send: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: vi.fn() },
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.ComponentProps<"a">) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: {
    metaConversionsAPI: {
      signalState: {
        queryOptions: ({ input }: { input: unknown }) => ({
          queryKey: ["signalState", input],
          queryFn: () => mocks.signalState(input),
        }),
      },
    },
  },
}))
vi.mock(
  "@/features/meta-conversions/actions/send-manual-capi-event.action",
  () => ({
    sendManualCapiEventAction: {
      bind: () => (input: unknown) => mocks.send(input),
    },
  }),
)
vi.mock("@/features/pipelines/components/shared/option-select", () => ({
  OptionSelect: ({
    ariaLabel,
    disabled,
    options,
    value,
    onValueChange,
  }: {
    ariaLabel?: string
    disabled?: boolean
    options: { value: string; label: string }[]
    value: string
    onValueChange: (value: string) => void
  }) => (
    <select
      aria-label={ariaLabel}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
      value={value}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}))

const PopoverOpen = createContext<{
  open: boolean
  setOpen: (open: boolean) => void
}>({ open: false, setOpen: () => undefined })

vi.mock("@chatbotx.io/ui/components/ui/popover", () => ({
  Popover: ({
    open,
    onOpenChange,
    children,
  }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    children: ReactNode
  }) => (
    <PopoverOpen.Provider value={{ open, setOpen: onOpenChange }}>
      {children}
    </PopoverOpen.Provider>
  ),
  PopoverTrigger: ({
    render,
  }: {
    render: ReactElement<{ onClick?: unknown }>
  }) => {
    const { open, setOpen } = useContext(PopoverOpen)
    return (
      <button
        aria-label={(render.props as { "aria-label": string })["aria-label"]}
        onClick={() => setOpen(!open)}
        type="button"
      />
    )
  },
  PopoverContent: ({ children }: { children: ReactNode }) => {
    const { open } = useContext(PopoverOpen)
    return open ? <div data-testid="content">{children}</div> : null
  },
  PopoverHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))

const connected = {
  support: "supported",
  connection: "connected",
  testMode: false,
  canSend: true,
  defaultCurrency: "VND",
  integrationId: "int-1",
  customerIdentifier: null,
  inbox: { id: "inbox-1", channel: "messenger" },
}
const eventOf = (status: string, extra: object = {}) => ({
  id: "evt-1",
  eventName: "Purchase",
  orderId: null,
  status,
  failureReason: null,
  duplicate: false,
  createdAt: new Date(0),
  sentAt: null,
  ...extra,
})

let container: HTMLDivElement
let root: Root
let queryClient: QueryClient

let channels: readonly string[] = ["messenger", "webchat"]

const tree = (conversationId: string) => (
  <QueryClientProvider client={queryClient}>
    <ManualCapiSignalPopover
      channels={channels}
      conversationId={conversationId}
      workspaceId="ws-1"
    />
  </QueryClientProvider>
)

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

const q = (selector: string) => container.querySelector(selector)
const byLabel = (label: string) => q(`[aria-label="${label}"]`) as HTMLElement
const content = () => q('[data-testid="content"]')

const setInput = (el: HTMLInputElement, value: string) => {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    setter?.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const click = (el: Element | null) => {
  act(() => {
    ;(el as HTMLElement).click()
  })
}

const openPopover = async () => {
  click(byLabel("metaConversions.manualSignal.openLabel"))
  await flush()
}

const signalButtons = () =>
  Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="toggle-group-item"]',
    ),
  )

const pickSignal = (label: string) => {
  const button = signalButtons().find((b) => b.textContent === label)
  click(button ?? null)
}

const sendButton = () =>
  container.querySelector<HTMLButtonElement>('button[type="submit"]')

const submit = () => {
  act(() => {
    q("form")?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    )
  })
}

const valueInput = () => q("#manual-capi-signal-value") as HTMLInputElement

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.signalState.mockResolvedValue(connected)
  mocks.send.mockResolvedValue({ data: eventOf("sent") })
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const render = (conversationId = "conv-1") => {
  act(() => {
    root.render(tree(conversationId))
  })
}

describe("ManualCapiSignalPopover", () => {
  test("renders nothing when no contact inbox is a CAPI channel", () => {
    channels = ["webchat", "telegram"]
    render()

    expect(byLabel("metaConversions.manualSignal.openLabel")).toBeNull()
    channels = ["messenger", "webchat"]
  })

  test("the trigger has a translated label and loads nothing until opened", async () => {
    render()

    expect(byLabel("metaConversions.manualSignal.openLabel")).not.toBeNull()
    expect(mocks.signalState).not.toHaveBeenCalled()
    await openPopover()
    expect(mocks.signalState).toHaveBeenCalledTimes(1)
  })

  test("shows a skeleton while the state loads", async () => {
    mocks.signalState.mockReturnValue(new Promise(() => undefined))
    render()
    await openPopover()

    expect(q('[data-testid="signal-skeleton"]')).not.toBeNull()
    expect(sendButton()).toBeNull()
  })

  test("lists the seven signals in the agreed order with Purchase selected", async () => {
    render()
    await openPopover()

    expect(signalButtons().map((b) => b.textContent)).toEqual([
      "metaConversions.fields.eventType.purchase",
      "metaConversions.fields.eventType.leadSubmitted",
      "metaConversions.fields.eventType.orderCreated",
      "metaConversions.fields.eventType.orderShipped",
      "metaConversions.fields.eventType.orderDelivered",
      "metaConversions.fields.eventType.orderCanceled",
      "metaConversions.fields.eventType.orderReturned",
    ])
    expect(signalButtons().map((b) => b.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
      "false",
      "false",
    ])
    expect(q('[role="group"][aria-labelledby]')).not.toBeNull()
  })

  test("the input row follows the signal kind: value and currency, or email or phone", async () => {
    render()
    await openPopover()

    expect(valueInput().type).toBe("number")
    expect(
      (
        q(
          'select[aria-label="metaConversions.manualSignal.currencyLabel"]',
        ) as HTMLSelectElement
      ).value,
    ).toBe("VND")
    expect(q("#manual-capi-signal-identifier")).toBeNull()

    pickSignal("metaConversions.fields.eventType.leadSubmitted")

    expect(q("#manual-capi-signal-identifier")).not.toBeNull()
    expect(valueInput()).toBeNull()
    expect(q("select")).toBeNull()
    expect(signalButtons()[1]?.getAttribute("aria-pressed")).toBe("true")
  })

  test.each([
    [
      "unsupportedChannel",
      "metaConversions.manualSignal.support.unsupportedChannel",
    ],
    [
      "unsupportedLogin",
      "metaConversions.manualSignal.support.unsupportedLogin",
    ],
  ])("explains an unsupported inbox (%s) and offers no Send", async (support, text) => {
    mocks.signalState.mockResolvedValue({ ...connected, support })
    render()
    await openPopover()

    expect(content()?.textContent).toContain(text)
    expect(sendButton()).toBeNull()
  })

  test("a member without the conversions permission sees the reason and no Send, whatever the connection", async () => {
    mocks.signalState.mockResolvedValue({ ...connected, canSend: false })
    render()
    await openPopover()

    expect(content()?.textContent).toContain(
      "metaConversions.manualSignal.noPermission",
    )
    expect(sendButton()).toBeNull()
    expect(container.querySelector("form")).toBeNull()
  })

  test("a member with the permission (or a super admin) gets the form and no reason", async () => {
    mocks.signalState.mockResolvedValue(connected)
    render()
    await openPopover()

    expect(content()?.textContent).not.toContain(
      "metaConversions.manualSignal.noPermission",
    )
    expect(sendButton()).not.toBeNull()
  })

  test.each([
    ["notConnected", "metaConversions.manualSignal.connection.notConnected"],
    ["reconnect", "metaConversions.manualSignal.connection.reconnect"],
  ])("a %s connection explains it, links to the Conversions drawer and offers no Send", async (connection, text) => {
    mocks.signalState.mockResolvedValue({ ...connected, connection })
    render()
    await openPopover()

    expect(content()?.textContent).toContain(text)
    expect(sendButton()).toBeNull()
    const links = Array.from(container.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    )
    expect(links).toContain(
      "/space/ws-1/conversions/destinations?destination=meta%3Amessenger%3Ainbox-1",
    )
  })

  test("the settings link opens the destination's Conversions drawer", async () => {
    mocks.signalState.mockResolvedValue({
      ...connected,
      inbox: { id: "inbox-2", channel: "whatsapp" },
      integrationId: "wa-7",
    })
    render()
    await openPopover()

    expect(
      byLabel("metaConversions.manualSignal.settingsLabel").getAttribute(
        "href",
      ),
    ).toBe(
      "/space/ws-1/conversions/destinations?destination=meta%3Awhatsapp%3Ainbox-2",
    )
  })

  test("warns that test mode sends to Test events", async () => {
    mocks.signalState.mockResolvedValue({ ...connected, testMode: true })
    render()
    await openPopover()

    expect(content()?.textContent).toContain(
      "metaConversions.manualSignal.testMode",
    )
    expect(sendButton()).not.toBeNull()
  })

  test("a failed load shows an alert and Retry loads again", async () => {
    mocks.signalState.mockRejectedValueOnce(new Error("boom"))
    render()
    await openPopover()

    expect(q('[role="alert"]')?.textContent).toContain(
      "metaConversions.manualSignal.loadFailed",
    )
    const retry = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "actions.retry",
    )
    click(retry ?? null)
    await flush()

    expect(mocks.signalState).toHaveBeenCalledTimes(2)
    expect(sendButton()).not.toBeNull()
  })

  test("Send is disabled until the fields are filled, then sends the typed order value", async () => {
    render()
    await openPopover()
    expect(sendButton()?.disabled).toBe(true)

    setInput(valueInput(), "19.99")
    expect(sendButton()?.disabled).toBe(false)
    submit()
    await flush()

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send).toHaveBeenCalledWith({
      eventName: "Purchase",
      value: "19.99",
      currency: "VND",
      idempotencyKey: expect.any(String),
    })
  })

  test("the Order ID row is shown for order signals only, above the value row", async () => {
    render()
    await openPopover()

    const orderId = q("#manual-capi-signal-order-id") as HTMLInputElement
    expect(orderId).not.toBeNull()
    const inputs = Array.from(container.querySelectorAll("input"))
    expect(inputs.indexOf(orderId)).toBeLessThan(inputs.indexOf(valueInput()))
    pickSignal("metaConversions.fields.eventType.orderShipped")
    expect(q("#manual-capi-signal-order-id")).not.toBeNull()
    pickSignal("metaConversions.fields.eventType.leadSubmitted")
    expect(q("#manual-capi-signal-order-id")).toBeNull()
  })

  test("sends the trimmed Order ID with the order value, and omits it when blank", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "noClickId" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "19.99")
    setInput(q("#manual-capi-signal-order-id") as HTMLInputElement, " ORD-7 ")
    submit()
    await flush()
    setInput(q("#manual-capi-signal-order-id") as HTMLInputElement, "  ")
    submit()
    await flush()

    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      eventName: "Purchase",
      value: "19.99",
      orderId: "ORD-7",
    })
    expect(mocks.send.mock.calls[1]?.[0]).not.toHaveProperty("orderId")
  })

  test("editing the Order ID starts a new idempotency key", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "noClickId" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()
    setInput(q("#manual-capi-signal-order-id") as HTMLInputElement, "A")
    submit()
    await flush()

    const keys = mocks.send.mock.calls.map((c) => c[0].idempotencyKey)
    expect(keys[0]).not.toBe(keys[1])
  })

  test("a lead never sends an Order ID typed before switching signal", async () => {
    render()
    await openPopover()
    setInput(q("#manual-capi-signal-order-id") as HTMLInputElement, "ORD-1")
    pickSignal("metaConversions.fields.eventType.leadSubmitted")
    setInput(q("#manual-capi-signal-identifier") as HTMLInputElement, "a@b.co")
    submit()
    await flush()

    expect(mocks.send.mock.calls[0]?.[0]).not.toHaveProperty("orderId")
  })

  test("a lead sends an email or a phone depending on what was typed", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "noClickId" }),
    })
    render()
    await openPopover()
    pickSignal("metaConversions.fields.eventType.leadSubmitted")

    setInput(q("#manual-capi-signal-identifier") as HTMLInputElement, "a@b.co")
    submit()
    await flush()
    setInput(
      q("#manual-capi-signal-identifier") as HTMLInputElement,
      "0912345678",
    )
    submit()
    await flush()

    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      eventName: "LeadSubmitted",
      email: "a@b.co",
    })
    expect(mocks.send.mock.calls[1]?.[0]).toMatchObject({
      eventName: "LeadSubmitted",
      phone: "0912345678",
    })
  })

  describe("lead identifier prefill", () => {
    const identifier = () =>
      q("#manual-capi-signal-identifier") as HTMLInputElement

    test.each([
      ["a phone", "+84382123123"],
      ["an email", "a@b.co"],
    ])("shows %s from the contact and sends it untouched", async (_n, value) => {
      mocks.signalState.mockResolvedValue({
        ...connected,
        customerIdentifier: value,
      })
      render()
      await openPopover()
      pickSignal("metaConversions.fields.eventType.leadSubmitted")

      expect(identifier().value).toBe(value)
      expect(sendButton()?.disabled).toBe(false)
      submit()
      await flush()
      expect(mocks.send.mock.calls[0]?.[0]).toMatchObject(
        value.includes("@") ? { email: value } : { phone: value },
      )
    })

    test("is empty and Send disabled when the contact has neither", async () => {
      render()
      await openPopover()
      pickSignal("metaConversions.fields.eventType.leadSubmitted")

      expect(identifier().value).toBe("")
      expect(sendButton()?.disabled).toBe(true)
    })

    test("keeps what the member typed", async () => {
      mocks.signalState.mockResolvedValue({
        ...connected,
        customerIdentifier: "+84382123123",
      })
      render()
      await openPopover()
      pickSignal("metaConversions.fields.eventType.leadSubmitted")
      setInput(identifier(), "x@y.co")
      click(byLabel("metaConversions.manualSignal.openLabel"))
      await openPopover()

      expect(identifier().value).toBe("x@y.co")
    })

    test("a Send button sits in the same row as the input, outside the input group", async () => {
      render()
      await openPopover()
      pickSignal("metaConversions.fields.eventType.leadSubmitted")

      expect(
        identifier()
          .closest('[data-slot="input-group"]')
          ?.contains(sendButton()),
      ).toBe(false)
    })
  })

  describe("inside the composer form", () => {
    const composerSubmit = vi.fn()

    const renderInComposer = () => {
      act(() => {
        root.render(
          <form
            onSubmit={(event) => {
              event.preventDefault()
              composerSubmit()
            }}
          >
            <QueryClientProvider client={queryClient}>
              <ManualCapiSignalPopover
                channels={channels}
                conversationId="conv-1"
                workspaceId="ws-1"
              />
            </QueryClientProvider>
          </form>,
        )
      })
    }

    beforeEach(() => composerSubmit.mockClear())

    // The popover's own form is the inner one; `submit()` targets the first.
    const submitPopoverForm = () => {
      act(() => {
        container
          .querySelector('[data-testid="content"] form')
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          )
      })
    }

    test("sending with the button never submits the composer", async () => {
      renderInComposer()
      await openPopover()
      setInput(valueInput(), "19.99")

      click(sendButton())
      await flush()

      expect(mocks.send).toHaveBeenCalledTimes(1)
      expect(composerSubmit).not.toHaveBeenCalled()
    })

    test("pressing Enter in a field never submits the composer", async () => {
      renderInComposer()
      await openPopover()
      setInput(valueInput(), "19.99")

      // Implicit submission: the browser fires submit on the field's own form.
      submitPopoverForm()
      await flush()

      expect(mocks.send).toHaveBeenCalledTimes(1)
      expect(composerSubmit).not.toHaveBeenCalled()
    })

    test("a submit that is not ready to send still stays out of the composer", async () => {
      renderInComposer()
      await openPopover()

      submitPopoverForm()
      await flush()

      expect(mocks.send).not.toHaveBeenCalled()
      expect(composerSubmit).not.toHaveBeenCalled()
    })
  })

  test("a double submit while sending sends once and freezes the fields", async () => {
    let resolveSend: (value: unknown) => void = () => undefined
    mocks.send.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve
      }),
    )
    render()
    await openPopover()
    setInput(valueInput(), "5")

    submit()
    submit()

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(valueInput().disabled).toBe(true)
    expect(signalButtons().every((b) => b.disabled)).toBe(true)

    act(() => {
      resolveSend({ data: eventOf("failed", { failureReason: "noClickId" }) })
    })
    await flush()
    expect(valueInput().disabled).toBe(false)
  })

  test("keeps the idempotency key for a retry, and uses a new one after a field change or a success", async () => {
    mocks.send
      .mockResolvedValueOnce({ serverError: "network" })
      .mockResolvedValue({
        data: eventOf("failed", { failureReason: "noClickId" }),
      })
    render()
    await openPopover()
    setInput(valueInput(), "5")

    submit() // fails
    await flush()
    submit() // retry of the same request
    await flush()
    submit() // success rotated the key
    await flush()
    setInput(valueInput(), "6")
    submit() // field change rotated the key
    await flush()

    const keys = mocks.send.mock.calls.map(
      ([input]) => (input as { idempotencyKey: string }).idempotencyKey,
    )
    expect(keys[0]).toBe(keys[1])
    expect(new Set(keys).size).toBe(3)
  })

  test("shows a failed request's message and keeps the form", async () => {
    mocks.send.mockResolvedValue({ serverError: "Value is invalid" })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    expect(q('[aria-live="polite"]')?.textContent).toContain("Value is invalid")
    expect(valueInput().value).toBe("5")
  })

  test("a successful send toasts, closes the popover and shows no inline result", async () => {
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "metaConversions.manualSignal.result.sent",
    )
    expect(content()).toBeNull()
    expect(mocks.send).toHaveBeenCalledTimes(1)
    await flush(120_000)
    expect(mocks.signalState).toHaveBeenCalledTimes(1)
  })

  test("a replay whose stored status is sent toasts the already-requested wording and closes", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("sent", { duplicate: true }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "metaConversions.manualSignal.result.alreadyRequested",
    )
    expect(content()).toBeNull()
  })

  test("reopening after a success starts clean with a fresh key", async () => {
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()
    await openPopover()

    expect(valueInput().value).toBe("")
    expect(q('[aria-live="polite"]')?.textContent).toBe("")
    setInput(valueInput(), "5")
    submit()
    await flush()
    const keys = mocks.send.mock.calls.map(
      ([input]) => (input as { idempotencyKey: string }).idempotencyKey,
    )
    expect(new Set(keys).size).toBe(2)
  })

  test("a sending result keeps the key so Send again replays it", async () => {
    mocks.send.mockResolvedValue({ data: eventOf("sending") })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()
    submit()
    await flush()

    const keys = mocks.send.mock.calls.map(
      ([input]) => (input as { idempotencyKey: string }).idempotencyKey,
    )
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe(keys[1])
  })

  test("a replay that is still sending says so", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("sending", { duplicate: true }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    expect(q('[aria-live="polite"]')?.textContent).toContain(
      "metaConversions.manualSignal.result.sending",
    )
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(content()).not.toBeNull()
  })

  test("a failed delivery shows the translated reason and links to the Error Log", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "deliveryFailed" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    const live = q('[aria-live="polite"]')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(content()).not.toBeNull()
    expect(live?.textContent).toContain("result.failed")
    expect(live?.textContent).toContain("failureReason.deliveryFailed")
    expect(live?.querySelector("a")?.getAttribute("href")).toBe(
      "/space/ws-1/error-logs",
    )
  })

  test("an outcome-unknown failure says Meta did not confirm, gives its reason and links to the Error Log", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "outcomeUnknown" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    const live = q('[aria-live="polite"]')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(content()).not.toBeNull()
    expect(live?.textContent).toContain("result.unconfirmed")
    expect(live?.textContent).not.toContain("result.failed")
    expect(live?.textContent).toContain("failureReason.outcomeUnknown")
    expect(live?.querySelector("a")?.getAttribute("href")).toBe(
      "/space/ws-1/error-logs",
    )
  })

  test("a failure that writes no Error Log row shows its reason but no link", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "noClickId" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    const live = q('[aria-live="polite"]')
    expect(live?.textContent).toContain("failureReason.noClickId")
    expect(live?.querySelector("a")).toBeNull()
  })

  test("every open loads the state again", async () => {
    render()
    await openPopover()
    click(byLabel("metaConversions.manualSignal.openLabel"))
    await openPopover()

    expect(mocks.signalState).toHaveBeenCalledTimes(2)
  })

  test("arrow keys move focus through the signal grid", async () => {
    render()
    await openPopover()
    const [first, second] = signalButtons()
    act(() => first.focus())

    act(() => {
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      )
    })

    await flush(50)
    expect(document.activeElement).toBe(second)
  })

  test("the gear link closes the popover so navigation cannot orphan it", async () => {
    render()
    await openPopover()
    expect(content()).not.toBeNull()

    click(byLabel("metaConversions.manualSignal.settingsLabel"))

    expect(content()).toBeNull()
  })

  test.each([
    ["notConnected"],
    ["reconnect"],
  ])("the Conversions button of a %s connection closes the popover", async (connection) => {
    mocks.signalState.mockResolvedValue({ ...connected, connection })
    render()
    await openPopover()

    click(
      Array.from(container.querySelectorAll("a")).find(
        (a) => a.textContent === "metaConversions.summary.manage",
      ) ?? null,
    )

    expect(content()).toBeNull()
  })

  test("the Error Log link closes the popover", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "deliveryFailed" }),
    })
    render()
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()

    click(q('[aria-live="polite"] a'))

    expect(content()).toBeNull()
  })

  test("switching conversation starts from a clean popover", async () => {
    mocks.send.mockResolvedValue({
      data: eventOf("failed", { failureReason: "noClickId" }),
    })
    render("conv-1")
    await openPopover()
    setInput(valueInput(), "5")
    submit()
    await flush()
    expect(q('[aria-live="polite"]')?.textContent).toContain("result.")

    render("conv-2")

    expect(content()).toBeNull()
    await openPopover()
    expect(valueInput().value).toBe("")
    expect(q('[aria-live="polite"]')?.textContent).toBe("")
    expect(mocks.signalState).toHaveBeenLastCalledWith({
      workspaceId: "ws-1",
      conversationId: "conv-2",
    })
  })
})
