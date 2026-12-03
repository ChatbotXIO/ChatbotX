// @vitest-environment jsdom
import { formFieldTypes, operatorTypes } from "@chatbotx.io/database/partials"
import { act, type ButtonHTMLAttributes, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { useFormContext } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  ContactFilterConditionDialog,
  isValidDateTimeConditionValue,
} from "@/features/contact-filter/components/contact-filter-condition-dialog"
import type {
  ConditionOption,
  FieldConfig,
} from "@/features/contact-filter/components/contact-filter-config"

vi.mock("@chatbotx.io/ui/components/form/combobox-field", () => ({
  ComboboxField: ({
    name,
    options,
  }: {
    name: string
    options: { label: string; value: string }[]
  }) => {
    const form = useFormContext()

    return (
      <select data-testid={`combobox-${name}`} {...form.register(name)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  },
}))

vi.mock("@chatbotx.io/ui/components/form/input-field", () => ({
  InputField: ({
    name,
    type,
    placeholder,
    label,
  }: {
    name: string
    type?: string
    placeholder?: string
    label?: string
  }) => {
    const form = useFormContext()
    const error = form.formState.errors[name]?.message

    return (
      <label>
        {label}
        <input
          aria-describedby={error ? `error-${name}` : undefined}
          aria-invalid={Boolean(error)}
          data-testid={`input-${name}`}
          placeholder={placeholder}
          type={type ?? "text"}
          {...form.register(name)}
        />
        {error ? (
          <p data-testid={`error-${name}`} id={`error-${name}`}>
            {String(error)}
          </p>
        ) : null}
      </label>
    )
  },
}))

vi.mock("@chatbotx.io/ui/components/form/multi-select-field", () => ({
  MultiSelectField: ({
    name,
    options,
  }: {
    name: string
    options: { label: string; value: string }[]
  }) => {
    const form = useFormContext()

    return (
      <select
        data-testid={`multi-select-${name}`}
        multiple
        {...form.register(name)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  },
}))

vi.mock("@chatbotx.io/ui/components/form/select-field", () => ({
  SelectField: ({
    name,
    options,
  }: {
    name: string
    options: { label: string; value: string }[]
  }) => {
    const form = useFormContext()

    return (
      <select data-testid={`select-${name}`} {...form.register(name)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  },
}))

vi.mock("@chatbotx.io/ui/components/ui/button", () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}))

vi.mock("@chatbotx.io/ui/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogDescription: () => null,
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h1>{children}</h1>,
}))

vi.mock("@chatbotx.io/ui/components/ui/form", async () => {
  const { FormProvider } = await import("react-hook-form")
  return { Form: FormProvider }
})

vi.mock("@/components/tiptap/plain-text-editor-field", () => ({
  PlainTextEditorField: ({
    name,
    placeholder,
    label,
  }: {
    name: string
    placeholder?: string
    label?: string
  }) => {
    const form = useFormContext()
    const error = form.formState.errors[name]?.message

    return (
      <label>
        {label}
        <input
          data-testid={`plain-text-${name}`}
          placeholder={placeholder}
          {...form.register(name)}
        />
        {error ? <p data-testid={`error-${name}`}>{String(error)}</p> : null}
      </label>
    )
  },
}))

vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (value: Date) => value.toISOString() }),
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    // The paste list's status lines are ICU strings; keep their params visible.
    ((key.startsWith("condition.textList.") ||
      key.startsWith("condition.exactMatch.") ||
      key === "condition.valueExample") &&
    params
      ? `${key} ${JSON.stringify(params)}`
      : undefined) ??
    {
      "actions.cancel": "Cancel",
      "actions.noRecordFound": "No record found",
      "actions.pleaseSelect": "Please select",
      "actions.save": "Save",
      "condition.datetimePlaceholder": "YYYY-MM-DD HH:mm",
      "condition.valuePlaceholder": "Type it...",
      "condition.yes": "Yes",
      "condition.no": "No",
      "fields.from.label": "From",
      "fields.to.label": "To",
    }[key] ??
    key,
}))

const conditionOptions: ConditionOption[] = [
  { label: "Is", value: operatorTypes.enum.eq },
  { label: "Has any value", value: operatorTypes.enum.isNotEmpty },
  { label: "Used", value: operatorTypes.enum.used },
  { label: "Between", value: operatorTypes.enum.isBetween },
]

const configs = {
  text: {
    name: "fullName",
    formField: formFieldTypes.enum.text,
    group: "contactInfo",
  },
  number: {
    name: "lastSeenMinutesAgo",
    formField: formFieldTypes.enum.number,
    group: "analytics",
  },
  datetime: {
    name: "lastSeen",
    formField: formFieldTypes.enum.datetime,
    group: "analytics",
  },
  boolean: {
    name: "blocked",
    formField: formFieldTypes.enum.boolean,
    group: "contactInfo",
  },
  select: {
    name: "gender",
    formField: formFieldTypes.enum.select,
    group: "contactInfo",
    options: [{ label: "Female", value: "female" }],
  },
  multiSelect: {
    name: "tags",
    formField: formFieldTypes.enum.multiSelect,
    group: "analytics",
    options: [{ label: "VIP", value: "tag-1" }],
  },
  couponTopic: {
    name: "couponTopic:topic-1",
    topicId: "topic-1",
    formField: formFieldTypes.enum.text,
    group: "topicCoupon",
  },
  customBoolean: {
    name: "customField:cf-1",
    customFieldId: "cf-1",
    customFieldType: "boolean",
    formField: formFieldTypes.enum.boolean,
    group: "customFields",
  },
} as const satisfies Record<string, FieldConfig>

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

const renderDialog = ({
  config,
  operator = operatorTypes.enum.eq,
  value = "x",
  enableVariables = false,
}: {
  config: FieldConfig
  operator?: string
  value?: string | string[]
  enableVariables?: boolean
}) => {
  const onSubmit = vi.fn()
  act(() => {
    root.render(
      <ContactFilterConditionDialog
        conditionOptions={conditionOptions}
        configs={[config]}
        enableVariables={enableVariables}
        initialDraft={{
          field: config.name,
          operator,
          value,
        }}
        key={`${config.name}:${operator}:${JSON.stringify(value)}:${enableVariables}`}
        onOpenChange={vi.fn()}
        onSubmit={onSubmit}
        open
        title="Condition"
      />,
    )
  })

  return { onSubmit }
}

describe("ContactFilterConditionDialog value inputs", () => {
  test("renders free-text inputs for text, number, and datetime values", () => {
    renderDialog({ config: configs.text })
    expect(
      container
        .querySelector('[data-testid="input-value"]')
        ?.getAttribute("placeholder"),
    ).toBe("Type it...")

    renderDialog({ config: configs.number })
    expect(
      container
        .querySelector('[data-testid="input-value"]')
        ?.getAttribute("type"),
    ).toBe("number")

    renderDialog({ config: configs.datetime, value: "2026-05-19 10:30" })
    expect(
      container
        .querySelector('[data-testid="input-value"]')
        ?.getAttribute("placeholder"),
    ).toBe("YYYY-MM-DD HH:mm")
  })

  test("renders variable-enabled plain text inputs only when requested", () => {
    renderDialog({ config: configs.datetime, enableVariables: true })

    expect(
      container
        .querySelector('[data-testid="plain-text-value"]')
        ?.getAttribute("placeholder"),
    ).toBe("YYYY-MM-DD HH:mm")
    expect(container.querySelector('[data-testid="input-value"]')).toBeNull()
  })

  // Custom/bot boolean fields mirror the Set Custom Field step: free text
  // input (picker opens on click) instead of the static-field select.
  test("renders a free text input for a custom boolean field", () => {
    renderDialog({ config: configs.customBoolean, value: "true" })

    expect(
      container.querySelector('[data-testid="input-value"]'),
    ).not.toBeNull()
    expect(container.querySelector('[data-testid="select-value"]')).toBeNull()
  })

  test("canonicalizes a typed boolean literal to true/false on submit", async () => {
    const { onSubmit } = renderDialog({
      config: configs.customBoolean,
      value: "Yes",
    })

    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        )
    })

    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ value: "true" }),
      )
    })
  })

  test("disables save for an unrecognized boolean value", () => {
    const { onSubmit } = renderDialog({
      config: configs.customBoolean,
      value: "maybe",
    })

    expect(
      (
        container.querySelector(
          'button[type="submit"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(true)
    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        )
    })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test("keeps boolean and option fields on select controls", () => {
    renderDialog({ config: configs.boolean, value: "true" })
    expect(
      container.querySelector('[data-testid="select-value"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain("fields.boolean.true")
    expect(container.textContent).toContain("fields.boolean.false")

    renderDialog({ config: configs.select, value: "female" })
    expect(
      container.querySelector('[data-testid="select-value"]'),
    ).not.toBeNull()

    renderDialog({ config: configs.multiSelect, value: ["tag-1"] })
    expect(
      container.querySelector('[data-testid="multi-select-value"]'),
    ).not.toBeNull()
  })

  test("renders two free-text inputs for interval values", () => {
    renderDialog({
      config: configs.datetime,
      operator: operatorTypes.enum.isBetween,
      value: ["2026-05-19 10:30", "2026-05-20 10:30"],
    })

    expect(
      container
        .querySelector('[data-testid="input-value.0"]')
        ?.getAttribute("placeholder"),
    ).toBe("YYYY-MM-DD HH:mm")
    expect(
      container
        .querySelector('[data-testid="input-value.1"]')
        ?.getAttribute("placeholder"),
    ).toBe("YYYY-MM-DD HH:mm")
  })

  test("validates datetime text and variable placeholders", () => {
    expect(isValidDateTimeConditionValue("2026-05-19 10:30")).toBe(true)
    expect(isValidDateTimeConditionValue("{{first_name}}")).toBe(true)
    expect(isValidDateTimeConditionValue("2026-13-40")).toBe(false)
    expect(isValidDateTimeConditionValue("junk")).toBe(false)
  })

  test("submits variable placeholder strings from variable-enabled inputs", async () => {
    const { onSubmit } = renderDialog({
      config: configs.datetime,
      enableVariables: true,
      value: "{{first_name}}",
    })

    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        )
    })

    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({
        field: "lastSeen",
        operator: operatorTypes.enum.eq,
        value: "{{first_name}}",
      })
    })
  })

  test("disables save for malformed datetime values", () => {
    const invalidDialog = renderDialog({
      config: configs.datetime,
      value: "2026-13-40",
    })
    expect(
      (
        container.querySelector(
          'button[type="submit"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(true)
    act(() => {
      container
        .querySelector("form")
        ?.dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        )
    })
    expect(invalidDialog.onSubmit).not.toHaveBeenCalled()

    renderDialog({ config: configs.datetime, value: "{{first_name}}" })
    expect(
      (
        container.querySelector(
          'button[type="submit"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(false)
  })

  test("keeps save enabled for coupon topic used without a value input", () => {
    renderDialog({
      config: configs.couponTopic,
      operator: operatorTypes.enum.used,
      value: "",
    })

    expect(container.querySelector('[data-testid="input-value"]')).toBeNull()
    expect(
      (
        container.querySelector(
          'button[type="submit"]',
        ) as HTMLButtonElement | null
      )?.disabled,
    ).toBe(false)
  })
})

describe("ContactFilterConditionDialog pasted id lists", () => {
  const whatsappId: FieldConfig = {
    name: "whatsappId",
    label: "WhatsApp ID",
    formField: formFieldTypes.enum.text,
    group: "whatsapp",
    identifier: { example: "84912345678" },
    freeTextValues: true,
  }

  const pasteBox = () =>
    container.querySelector("textarea") as HTMLTextAreaElement
  const status = () => container.querySelector('[role="status"]')
  const saveButton = () =>
    container.querySelector('button[type="submit"]') as HTMLButtonElement
  const buttonByText = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(text),
    )

  const paste = (text: string) => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(pasteBox(), text)
      pasteBox().dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  const renderList = (operator: string = operatorTypes.enum.in) =>
    renderDialog({ config: whatsappId, operator, value: [] })

  test("shows a paste box for is any of / is none of and a single input for is", () => {
    for (const operator of [operatorTypes.enum.in, operatorTypes.enum.notIn]) {
      renderList(operator)
      expect(pasteBox()).not.toBeNull()
    }

    renderDialog({ config: whatsappId, operator: operatorTypes.enum.eq })
    expect(container.querySelector("textarea")).toBeNull()
    expect(
      container
        .querySelector('[data-testid="input-value"]')
        ?.getAttribute("placeholder"),
    ).toContain("84912345678")
  })

  test("splits on newlines, commas, semicolons and tabs but never on spaces", async () => {
    const { onSubmit } = renderList()

    paste(
      "+84 912 345 678\n84922222222, 84933333333;84944444444\t84955555555\r\n",
    )

    expect(status()?.textContent).toContain('"count":5')
    await act(async () => saveButton().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        field: "whatsappId",
        operator: "in",
        value: [
          "84912345678",
          "84922222222",
          "84933333333",
          "84944444444",
          "84955555555",
        ],
      }),
    )
  })

  test("normalizes and removes duplicates, and says how many", async () => {
    const { onSubmit } = renderList()

    paste("84911111111\n+84 911 111 111\n84911111111")

    expect(status()?.textContent).toContain('"count":1')
    expect(status()?.textContent).toContain('"count":2')
    await act(async () => saveButton().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ value: ["84911111111"] }),
    )
  })

  test("blocks saving while a value is invalid and names it", () => {
    const { onSubmit } = renderList()

    paste("84911111111\nnot-a-number")

    expect(saveButton().disabled).toBe(true)
    expect(status()?.textContent).toContain("not-a-number")
    act(() => saveButton().click())
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test("blocks saving above 500 values without truncating, and allows exactly 500", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `8491${index + 1_000_000}`)
    renderList()

    paste(ids(501).join("\n"))
    expect(saveButton().disabled).toBe(true)
    expect(status()?.textContent).toContain('"max":500')
    expect(status()?.textContent).toContain('"extra":1')

    paste(ids(500).join("\n"))
    expect(saveButton().disabled).toBe(false)
  })

  test("Clear all empties the box and blocks saving", () => {
    renderList()
    paste("84911111111\n84922222222")
    expect(saveButton().disabled).toBe(false)

    act(() => buttonByText("condition.textList.clearAll")?.click())

    expect(pasteBox().value).toBe("")
    expect(saveButton().disabled).toBe(true)
    expect(buttonByText("condition.textList.clearAll")).toBeUndefined()
  })

  test("announces its status politely and is described by it", () => {
    renderList()
    paste("84911111111")

    expect(status()?.getAttribute("aria-live")).toBe("polite")
    expect(pasteBox().getAttribute("aria-describedby")).toBe(status()?.id)
    expect(pasteBox().tabIndex).toBe(0)
    expect(buttonByText("condition.textList.clearAll")?.type).toBe("button")
  })

  test("keeps a {{variable}} as typed only when variables are enabled", async () => {
    const { onSubmit } = renderDialog({
      config: whatsappId,
      operator: operatorTypes.enum.in,
      value: [],
      enableVariables: true,
    })

    paste("{{whatsapp_id}}\n84911111111")

    await act(async () => saveButton().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ value: ["{{whatsapp_id}}", "84911111111"] }),
    )

    renderList()
    paste("{{whatsapp_id}}")
    expect(saveButton().disabled).toBe(true)
  })

  test.each([
    operatorTypes.enum.in,
    operatorTypes.enum.notIn,
  ])("rejects a digit-bearing {{placeholder}} pasted for %s instead of reading it as an id", (operator) => {
    const { onSubmit } = renderList(operator)

    paste("{{phone_2}}")

    expect(saveButton().disabled).toBe(true)
    expect(status()?.textContent).toContain("{{phone_2}}")
    act(() => saveButton().click())
    expect(onSubmit).not.toHaveBeenCalled()
  })

  test("keeps a digit-bearing {{placeholder}} as typed on the flow surface", async () => {
    const { onSubmit } = renderDialog({
      config: whatsappId,
      operator: operatorTypes.enum.notIn,
      value: [],
      enableVariables: true,
    })

    paste("{{phone_2}}")

    await act(async () => saveButton().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ value: ["{{phone_2}}"] }),
    )
  })

  test("tells a free-text id list to paste one per line and any other to also use commas", () => {
    renderList()
    expect(pasteBox().placeholder.split("\n")[0]).toBe(
      "condition.textList.placeholder",
    )

    renderDialog({
      config: {
        ...whatsappId,
        name: "apiExternalId",
        label: "API external ID",
        identifier: { example: "customer-1001" },
      },
      operator: operatorTypes.enum.in,
      value: [],
    })
    expect(pasteBox().placeholder.split("\n")[0]).toBe(
      "condition.textList.placeholderLines",
    )
  })

  test("lists a contact id by numeric ids only", async () => {
    const contactId: FieldConfig = {
      name: "contactId",
      label: "Contact ID",
      formField: formFieldTypes.enum.text,
      group: "contactInfo",
      freeTextValues: true,
    }
    const { onSubmit } = renderDialog({
      config: contactId,
      operator: operatorTypes.enum.in,
      value: [],
    })

    paste("123\n456")
    await act(async () => saveButton().click())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ value: ["123", "456"] }),
    )
  })
})

describe("ContactFilterConditionDialog exact-match value reasons", () => {
  const exactField = (name: string, label: string): FieldConfig => ({
    name,
    label,
    formField: formFieldTypes.enum.text,
    group: "contactInfo",
    identifier: { example: "1" },
    freeTextValues: true,
  })
  const whatsappId = exactField("whatsappId", "WhatsApp ID")
  const psid = exactField("messengerPsid", "PSID")
  const contactId: FieldConfig = {
    name: "contactId",
    label: "Contact ID",
    formField: formFieldTypes.enum.text,
    group: "contactInfo",
    freeTextValues: true,
  }

  const saveButton = () =>
    container.querySelector('button[type="submit"]') as HTMLButtonElement
  const input = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`) as HTMLInputElement
  const reason = () => container.querySelector('[data-testid="error-value"]')

  const type = (testId: string, text: string) => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set
    act(() => {
      setValue?.call(input(testId), text)
      input(testId).dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  test("says the value is not a valid id of this field, naming the field", () => {
    renderDialog({ config: whatsappId, value: "" })
    type("input-value", "abc")

    expect(reason()?.textContent).toBe(
      'condition.exactMatch.invalid {"field":"WhatsApp ID","max":1024}',
    )
    expect(saveButton().disabled).toBe(true)
    expect(input("input-value").getAttribute("aria-describedby")).toBe(
      reason()?.id,
    )
    expect(input("input-value").getAttribute("aria-invalid")).toBe("true")
  })

  test("explains a non-numeric contact id", () => {
    renderDialog({ config: contactId, value: "" })
    type("input-value", "abc")

    expect(reason()?.textContent).toContain("condition.exactMatch.invalid")
    expect(reason()?.textContent).toContain("Contact ID")
  })

  test("explains that variables only work in a flow Condition step", () => {
    renderDialog({ config: psid, value: "" })
    type("input-value", "{{x}}")

    expect(reason()?.textContent).toContain(
      "condition.exactMatch.variablesNotAllowed",
    )
    expect(saveButton().disabled).toBe(true)
  })

  test("accepts a variable, with no reason, in a flow Condition step", () => {
    renderDialog({ config: psid, value: "", enableVariables: true })
    type("plain-text-value", "{{x}}")

    expect(reason()).toBeNull()
    expect(saveButton().disabled).toBe(false)
  })

  test("explains a value over the length cap", () => {
    renderDialog({ config: psid, value: "" })
    type("input-value", "1".repeat(1025))

    expect(reason()?.textContent).toContain("condition.exactMatch.tooLong")
    expect(reason()?.textContent).toContain('"max":1024')
  })

  test("shows nothing for an untouched input, even an empty one", () => {
    renderDialog({ config: whatsappId, value: "" })

    expect(reason()).toBeNull()
    expect(saveButton().disabled).toBe(true)
  })

  test("removes the reason once the value is valid and enables save", () => {
    renderDialog({ config: whatsappId, value: "" })
    type("input-value", "abc")
    expect(reason()).not.toBeNull()

    type("input-value", "84912345678")

    expect(reason()).toBeNull()
    expect(saveButton().disabled).toBe(false)
  })

  test("shows no reason on a field that is not an exact-match id", () => {
    renderDialog({ config: configs.text, value: "" })
    type("input-value", "abc")

    expect(reason()).toBeNull()
  })
})
