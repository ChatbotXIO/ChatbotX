// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useForm, useFormContext } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { TwilioSmsConnectForm } from "../twilio-sms-connect-form"

const mocks = vi.hoisted(() => ({
  listTwilioNumbers: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInvalidateInboxes: () => vi.fn(),
}))
vi.mock("@/lib/errors/client-handler", () => ({
  clientErrorHandler: vi.fn(),
}))
vi.mock("@/lib/orpc/orpc", () => ({
  client: { sms: { listTwilioNumbers: mocks.listTwilioNumbers } },
}))
vi.mock("@/lib/orpc/query", () => ({
  orpc: { sms: { key: () => ["sms"] } },
}))
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock("../../actions/connect-twilio.action", () => ({
  connectTwilioSmsAction: { bind: () => vi.fn() },
}))
vi.mock("@hookform/resolvers/zod", () => ({ zodResolver: vi.fn() }))
vi.mock("@next-safe-action/adapter-react-hook-form/hooks", () => ({
  useHookFormAction: (
    _action: unknown,
    _resolver: unknown,
    options: { formProps: { defaultValues: Record<string, unknown> } },
  ) => {
    const form = useForm({ defaultValues: options.formProps.defaultValues })
    return { form, handleSubmitWithAction: vi.fn() }
  },
}))
vi.mock("@chatbotx.io/ui/components/form/input-field", () => ({
  InputField: ({ name, label }: { name: string; label: string }) => {
    const { register } = useFormContext()
    return <input aria-label={label} {...register(name)} />
  },
}))
vi.mock("@chatbotx.io/ui/components/form/checkbox-group-field", () => ({
  CheckboxGroupField: ({
    name,
    options,
  }: {
    name: string
    options: {
      value: string
      label: string
      disabled?: boolean
      description?: string
      below?: React.ReactNode
    }[]
  }) => {
    const { register } = useFormContext()
    return (
      <div>
        {options.map((option) => (
          <div data-row={option.value} key={option.value}>
            <input
              aria-label={option.label}
              disabled={option.disabled}
              type="checkbox"
              value={option.value}
              {...register(name)}
            />
            <span data-description>{option.description}</span>
            {option.below}
          </div>
        ))}
      </div>
    )
  },
}))

let container: HTMLDivElement
let root: Root

const setInput = (label: string, value: string) => {
  const input = container.querySelector(
    `input[aria-label="${label}"]`,
  ) as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(label),
  ) as HTMLButtonElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  mocks.listTwilioNumbers.mockResolvedValue({
    data: [
      {
        sid: "PN1",
        phoneNumber: "+15550000001",
        friendlyName: "+15550000001",
        smsCapable: true,
        mmsCapable: true,
        connectedInboxId: null,
        inUseBy: "https://example.com/a/very/long/sms/webhook/path",
      },
      {
        sid: "PN2",
        phoneNumber: "+15550000002",
        friendlyName: "+15550000002",
        smsCapable: false,
        mmsCapable: false,
        connectedInboxId: null,
        inUseBy: null,
      },
    ],
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root.render(<TwilioSmsConnectForm onDone={vi.fn()} workspaceId="w-1" />)
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("TwilioSmsConnectForm", () => {
  test("Connect button stays disabled until a number is selected", async () => {
    const connect = () => button("actions.connect")
    expect(connect().disabled).toBe(true)

    setInput("channels.sms.accountSidLabel", "AC1")
    setInput("channels.sms.authTokenLabel", "tok")
    // Credentials alone never enable Connect: numbers are not loaded yet.
    expect(connect().disabled).toBe(true)

    await act(async () => {
      button("channels.sms.loadNumbers").click()
      await Promise.resolve()
    })
    expect(mocks.listTwilioNumbers).toHaveBeenCalledWith({
      workspaceId: "w-1",
      accountSid: "AC1",
      authToken: "tok",
    })
    expect(connect().disabled).toBe(true)

    // A non-SMS number cannot be picked.
    const nonSms = container.querySelector(
      'input[value="PN2"]',
    ) as HTMLInputElement
    expect(nonSms.disabled).toBe(true)

    const sms = container.querySelector(
      'input[value="PN1"]',
    ) as HTMLInputElement
    expect(sms.disabled).toBe(false)
    act(() => {
      sms.click()
    })
    expect(connect().disabled).toBe(false)
  })

  test("shows the in-use warning on its own line, not in the description", async () => {
    setInput("channels.sms.accountSidLabel", "AC1")
    setInput("channels.sms.authTokenLabel", "tok")
    await act(async () => {
      button("channels.sms.loadNumbers").click()
      await Promise.resolve()
    })

    const row = container.querySelector('[data-row="PN1"]') as HTMLElement
    // No MMS hint: outbound MMS is not offered yet.
    expect(row.querySelector("[data-description]")?.textContent).toBe("")
    expect(
      row.querySelector('[data-slot="sms-in-use-warning"]')?.textContent,
    ).toBe("channels.sms.inUseWarning")
    expect(
      container.querySelector(
        '[data-row="PN2"] [data-slot="sms-in-use-warning"]',
      ),
    ).toBeNull()
  })
})
