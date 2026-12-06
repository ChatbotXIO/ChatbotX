// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  bind: vi.fn(),
  onSuccess: {
    value: undefined as
      | undefined
      | ((args: {
          data: { success: true } | { success: false; refusal: string }
          input?: { contact: string }
        }) => void),
  },
  onError: { value: undefined as undefined | (() => void) },
}))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (
    _action: unknown,
    options: {
      onSuccess?: typeof mocks.onSuccess.value
      onError?: typeof mocks.onError.value
    },
  ) => {
    mocks.onSuccess.value = options.onSuccess
    mocks.onError.value = options.onError
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/event", () => ({
  sendConversionTestEventAction: { bind: mocks.bind },
}))
// The popover's content is rendered in place, open or not.
vi.mock("@chatbotx.io/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ render }: { render: ReactNode }) => render,
  PopoverContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}))
vi.mock("@/features/contacts/components/contact-search-combobox", () => ({
  ContactSearchCombobox: ({
    onSelect,
    inboxIds,
  }: {
    onSelect: (contact: { id: string; name: string }) => void
    inboxIds?: string[]
  }) => (
    <button
      data-inboxes={inboxIds?.join(",")}
      data-testid="contact-picker"
      onClick={() => onSelect({ id: "9", name: "Lan" })}
      type="button"
    >
      pick
    </button>
  ),
}))

const { TestStep } = await import(
  "@/features/conversions/components/wizard-test-step"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const destination = {
  destinationKey: "meta:messenger:1",
  channel: "messenger",
  integrationId: "int-1",
  inboxId: "inbox-7",
  setup: { classification: "ready", stage: null, steps: [] },
} as unknown as Parameters<typeof TestStep>[0]["destination"]

const access = makeConversionsAccess({ mustPickContact: true })

describe("wizard step 3: test send", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (
    overrides: Partial<typeof access>,
    onChanged: () => void = vi.fn(),
  ) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <TestStep destination={destination} onChanged={onChanged} />
        </ConversionsAccessProvider>,
      )
    })
  }
  const typeCode = (value: string) => {
    const input = container.querySelector("input") as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setter?.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const sendButton = () =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("conversions.wizard.test.send"),
    ) as HTMLButtonElement

  const pickContact = () =>
    act(() =>
      (
        container.querySelector(
          '[data-testid="contact-picker"]',
        ) as HTMLButtonElement
      ).click(),
    )

  test("every member picks the customer from this destination's own customers; there is no automatic pick", () => {
    render({ mustPickContact: false })
    const picker = container.querySelector(
      '[data-testid="contact-picker"]',
    ) as HTMLElement
    expect(picker.dataset.inboxes).toBe("inbox-7")
    typeCode("TEST1")
    expect(sendButton().disabled).toBe(true)
    expect(container.textContent).toContain(
      "conversions.wizard.test.needCustomer",
    )
  })

  test("Send test needs a customer and a non-blank code, and says which is missing", () => {
    render({})
    expect(sendButton().disabled).toBe(true)
    expect(container.textContent).toContain(
      "conversions.wizard.test.needCustomer",
    )

    pickContact()
    // The picker's button now names the chosen customer.
    expect(container.querySelector("[aria-labelledby]")?.textContent).toContain(
      "Lan",
    )
    expect(sendButton().disabled).toBe(true)
    expect(container.textContent).toContain("conversions.wizard.test.needCode")

    typeCode("   ")
    expect(sendButton().disabled).toBe(true)

    typeCode("TEST1")
    expect(sendButton().disabled).toBe(false)
    expect(container.textContent).not.toContain("conversions.wizard.test.need")
    act(() => sendButton().click())
    expect(mocks.execute).toHaveBeenCalledWith({
      channel: "messenger",
      testEventCode: "TEST1",
      contact: "id:9",
    })
  })

  test("a member with no contacts access gets a clear reason, not a picker, and cannot send", () => {
    render({ canSearchContacts: false })
    expect(container.querySelector('[data-testid="contact-picker"]')).toBeNull()
    expect(container.textContent).toContain(
      "conversions.wizard.test.noContactAccess",
    )
    typeCode("TEST1")
    expect(sendButton().disabled).toBe(true)
  })

  test("the code says which Events Manager channel it comes from", () => {
    render({})
    expect(container.textContent).toContain(
      "conversions.wizard.test.channelHint.messaging",
    )
  })

  test("a refusal for lack of a customer is an alert with its own message, not a hidden picker", () => {
    render({})
    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: "sampleCustomerRequired" },
      }),
    )
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.wizard.test.errors.sampleCustomerRequired",
    )
  })

  test("Meta rejecting the test says so in plain words (never its own text) and reloads the destination", () => {
    const onChanged = vi.fn()
    render({}, onChanged)

    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: "testEventFailed" },
      }),
    )

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.send.refusals.testEventFailed",
    )
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  test.each([
    "contactNotFound",
    "contactNoConversation",
    "testEventCodeInvalid",
  ])("the %s refusal shows its own translated message", (code) => {
    render({ mustPickContact: false })
    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: code },
        input: { contact: "id:9" },
      }),
    )
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      `conversions.wizard.test.errors.${code}`,
    )
  })

  test("a customer the server refused as unusable keeps Send off with the reason, until another customer is chosen", () => {
    render({})
    typeCode("TEST1")
    pickContact()
    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: "contactNoConversation" },
        input: { contact: "id:9" },
      }),
    )

    expect(sendButton().disabled).toBe(true)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.wizard.test.errors.contactNoConversation",
    )

    // Re-picking the same customer: Send is still off, and the reason stays.
    pickContact()
    expect(sendButton().disabled).toBe(true)
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.wizard.test.errors.contactNoConversation",
    )
  })

  test("the refusal marks the customer that send was for, not whoever is picked when it arrives", () => {
    render({})
    typeCode("TEST1")
    pickContact()
    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: "contactNoConversation" },
        input: { contact: "id:5" },
      }),
    )

    expect(sendButton().disabled).toBe(false)
  })

  test("any other failure shows the generic translated message, never the server's text", () => {
    render({ mustPickContact: false })
    act(() => mocks.onError.value?.())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "conversions.wizard.test.errors.failed",
    )
  })

  test("a failed test send reloads the destination: the failure is recorded on it", () => {
    const onChanged = vi.fn()
    render({ mustPickContact: false }, onChanged)

    act(() => mocks.onError.value?.())

    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  test("a refusal that sent nothing does not reload", () => {
    const onChanged = vi.fn()
    render({ mustPickContact: false }, onChanged)

    act(() =>
      mocks.onSuccess.value?.({
        data: { success: false, refusal: "contactNotFound" },
      }),
    )

    expect(onChanged).not.toHaveBeenCalled()
  })

  test("a sent test says so and reports the change", () => {
    render({ mustPickContact: false })
    act(() => mocks.onSuccess.value?.({ data: { success: true } }))
    expect(container.textContent).toContain("conversions.wizard.test.sent")
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
