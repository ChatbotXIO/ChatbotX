import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useFormContext } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { EditContactField } from "@/features/contacts/edit-contact-field"
import type {
  ContactEditableField,
  ContactResource,
} from "@/features/contacts/schema/resource"

/**
 * The popover form must submit ONLY the opened field. A phone field opened and
 * cancelled earlier must not be resubmitted (as an empty `phoneNumber`) when a
 * different field is saved: that would mark the phone as cleared for good.
 */

const mocks = vi.hoisted(() => ({ submit: vi.fn() }))

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("next-safe-action/hooks", () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}))
vi.mock("@/features/contacts/actions/update-contact-field.action", () => ({
  updateContactFieldAction: { bind: () => mocks.submit },
}))
vi.mock(
  "@/features/contacts/actions/delete-contact-custom-field.action",
  () => ({
    deleteContactCustomFieldAction: { bind: () => vi.fn() },
  }),
)
vi.mock("@/features/contact-filter/lib/timezone", () => ({
  getBrowserTimezone: () => "Asia/Ho_Chi_Minh",
}))
vi.mock(
  "@/features/workspaces/provider/workspace-display-settings-provider",
  () => ({ useTimeDisplayFormat: () => ({ datePickerProps: {} }) }),
)
vi.mock("@/features/bot-fields/account-field-value-input", () => ({
  BotFieldValueInput: ({ name }: { name: string }) => {
    const { register } = useFormContext()
    return name ? <input data-testid="value" {...register(name)} /> : null
  },
}))
vi.mock("@chatbotx.io/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTitle: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

const field = (key: string, value: string): ContactEditableField =>
  ({ key, label: key, value, type: "shortText" }) as ContactEditableField

describe("EditContactField", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.submit.mockReset()
    mocks.submit.mockResolvedValue({ data: {} })
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (
    open: boolean,
    targetField: ContactEditableField | null,
    onUpdated?: (
      key: string,
      value: string,
      storedContact?: ContactResource,
    ) => void,
  ) =>
    act(() => {
      root.render(
        <EditContactField
          anchor={null}
          contactId="c-1"
          onOpenChange={vi.fn()}
          onUpdated={onUpdated}
          open={open}
          targetField={targetField}
          workspaceId="ws-1"
        />,
      )
    })

  test("a cancelled field is not submitted with the next field", async () => {
    render(true, field("phoneNumber", ""))
    render(false, null)
    render(true, field("firstName", "Ann"))

    const form = container.querySelector("form") as HTMLFormElement
    await act(() => {
      form.requestSubmit()
    })

    expect(mocks.submit).toHaveBeenCalledTimes(1)
    const submitted = mocks.submit.mock.calls[0]?.[0] as Record<string, string>
    expect(submitted).toEqual({
      firstName: "Ann",
      clientTimezone: "Asia/Ho_Chi_Minh",
      contactInboxId: "",
    })
    expect(submitted).not.toHaveProperty("phoneNumber")
  })

  test("hands the stored contact the action returned to onUpdated, so the new name shows at once", async () => {
    const storedContact = {
      id: "c-1",
      fullName: "Bence Nagy",
    } as ContactResource
    mocks.submit.mockResolvedValue({ data: { contact: storedContact } })
    const onUpdated = vi.fn()
    render(true, field("firstName", "Bence"), onUpdated)

    const form = container.querySelector("form") as HTMLFormElement
    await act(() => {
      form.requestSubmit()
    })

    expect(onUpdated).toHaveBeenCalledWith("firstName", "Bence", storedContact)
  })

  test("shows the field's hint, and offers Delete only for a custom field", () => {
    render(true, {
      ...field("fullName", "Nagy Laszlo Bence"),
      hint: "Name shown in your inbox.",
    })
    expect(container.textContent).toContain("Name shown in your inbox.")
    expect(container.textContent).not.toContain("actions.delete")

    render(true, { ...field("123", "x"), isCustomField: true })
    expect(container.textContent).toContain("actions.delete")
  })
})
