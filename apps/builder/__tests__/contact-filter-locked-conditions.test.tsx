// @vitest-environment jsdom

import { formFieldTypes } from "@chatbotx.io/database/partials"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  type FieldValues,
  FormProvider,
  type UseFormReturn,
  useForm,
} from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const { mockUseContactFilterConfigs } = vi.hoisted(() => ({
  mockUseContactFilterConfigs: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}))

vi.mock(
  "@/features/contact-filter/components/use-contact-filter-configs",
  () => ({ useContactFilterConfigs: mockUseContactFilterConfigs }),
)
vi.mock(
  "@/features/contact-filter/components/contact-filter-condition-form",
  () => ({ ContactFilterConditionForm: () => null }),
)
vi.mock(
  "@/features/contact-filter/components/contact-filter-condition-dialog",
  () => ({ ContactFilterConditionEditDialog: () => null }),
)
vi.mock("@chatbotx.io/ui/components/form/radio-group-field", () => ({
  RadioGroupField: () => null,
}))

const { ContactFilter } = await import(
  "@/features/contact-filter/components/contact-filter"
)

const whatsappIdCondition = {
  field: "whatsappId",
  operator: "in",
  value: ["84901234567"],
}
const nameCondition = { field: "fullName", operator: "contains", value: "Ada" }

describe("ContactFilter locked conditions", () => {
  let container: HTMLDivElement
  let root: Root
  let form: UseFormReturn<FieldValues>

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    mockUseContactFilterConfigs.mockReturnValue({
      configs: [
        {
          name: "fullName",
          label: "Full name",
          formField: formFieldTypes.enum.text,
          group: "contactInfo",
        },
      ],
      conditionOptions: [],
      operatorLabelByValue: new Map([
        ["in", "Includes"],
        ["contains", "Contains"],
      ]),
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  const Harness = ({ lockedFields }: { lockedFields: string[] }) => {
    form = useForm<FieldValues>({
      defaultValues: {
        contactFilter: {
          operator: "and",
          timezone: "UTC",
          conditions: [whatsappIdCondition, nameCondition],
        },
      },
    })
    return (
      <FormProvider {...form}>
        <ContactFilter
          excludeFields={["whatsappId"]}
          lockedFields={lockedFields as never}
          parentName="contactFilter"
        />
      </FormProvider>
    )
  }

  test("keeps a locked condition in the form, masks its value and offers no edit or remove", () => {
    act(() => root.render(<Harness lockedFields={["whatsappId"]} />))

    expect(form.getValues("contactFilter.conditions")).toEqual([
      whatsappIdCondition,
      nameCondition,
    ])
    const text = container.textContent ?? ""
    expect(text).toContain("condition.restricted.label")
    expect(text).toContain("condition.restricted.value")
    expect(text).not.toContain("84901234567")
    // Only the unrestricted row has edit and remove buttons.
    expect(container.querySelectorAll("button")).toHaveLength(2)
  })

  test("still prunes an excluded condition that is not locked", () => {
    act(() => root.render(<Harness lockedFields={[]} />))

    expect(form.getValues("contactFilter.conditions")).toEqual([nameCondition])
  })
})

describe("ContactListFilterPanel invalid link filter", () => {
  test("shows the invalid filter as a removable chip", async () => {
    const { ContactListFilterPanel } = await import(
      "@/features/contact-filter/components/contact-list-filter"
    )
    mockUseContactFilterConfigs.mockReturnValue({
      configs: [],
      conditionOptions: [],
      operatorLabelByValue: new Map(),
    })
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    const onRemove = vi.fn()

    act(() =>
      root.render(
        <ContactListFilterPanel
          filter={{ operator: "and", conditions: [] }}
          onFilterChange={() => undefined}
          onRemoveInvalidFilter={onRemove}
        />,
      ),
    )
    expect(container.textContent).toContain(
      "fields.contactFilter.invalidFilter",
    )
    act(() =>
      container.querySelector<HTMLButtonElement>("[aria-label]")?.click(),
    )
    expect(onRemove).toHaveBeenCalledOnce()

    act(() => root.unmount())
    container.remove()
  })
})
