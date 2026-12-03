import {
  dateToExpirationTimeMs,
  type TemplateComponent,
} from "@chatbotx.io/flow-config"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, type UseFormReturn, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const picker = vi.hoisted(() => ({
  props: null as {
    hourCycle?: 12 | 24
    onChange: (date: Date | undefined) => void
  } | null,
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@chatbotx.io/ui/components/ui/date-picker", () => ({
  DateTimePicker: (props: NonNullable<typeof picker.props>) => {
    picker.props = props
    return null
  },
}))

// Heavy collaborators of unrelated button types; the payment field is real.
vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: ({ name }: { name: string }) => (
    <input data-testid="editor" name={name} readOnly />
  ),
}))
vi.mock("@/features/custom-fields/create-custom-field", () => ({
  CreateCustomFieldDialog: () => null,
}))
vi.mock("@/features/custom-fields/custom-field-select", () => ({
  CustomFieldSelect: () => null,
}))
vi.mock("@/features/custom-fields/provider/custom-field-hook", () => ({
  useInvalidateCustomFields: () => vi.fn(),
}))
vi.mock(
  "@/features/flows/react-flow/stores/whatsapp-flow-store-provider",
  () => ({ useWhatsappFlow: () => [] }),
)
vi.mock(
  "@/features/integration-whatsapp/flows/flow-file-mapping-field",
  () => ({
    FILE_ANSWER_CUSTOM_FIELD_TYPES: [],
    FlowFileAnswerBadge: () => null,
    FlowFileMappingField: () => null,
  }),
)
vi.mock(
  "@/features/integration-whatsapp/flows/lib/build-flow-field-mappings",
  () => ({ buildFlowFieldMappings: vi.fn(), collectFlowOutputs: vi.fn() }),
)
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/lib/orpc/orpc", () => ({ client: {} }))
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/meta-catalog-product-select",
  () => ({ MetaCatalogProductSelect: () => null }),
)
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/mpm-sections-field",
  () => ({ MpmSectionsField: () => null }),
)

const { TemplateParamsForm } = await import(
  "@/features/integration-whatsapp/message-templates/components/template-params-form"
)

const offer: TemplateComponent[] = [
  {
    type: "LIMITED_TIME_OFFER",
    limited_time_offer: { has_expiration: true },
  },
]

describe("TemplateParamsForm limited-time-offer picker", () => {
  let container: HTMLDivElement
  let root: Root
  let form: UseFormReturn<{ params?: { limited_time_offer?: unknown } }>

  function Harness({ hourCycle }: { hourCycle?: 12 | 24 }) {
    form = useForm()
    return (
      <FormProvider {...form}>
        <TemplateParamsForm
          components={offer}
          datePickerProps={hourCycle ? { hourCycle } : undefined}
          parentName="params"
        />
      </FormProvider>
    )
  }

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    picker.props = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  test("passes the Inbox clock format to the expiry picker", () => {
    act(() => root.render(<Harness hourCycle={12} />))

    expect(picker.props?.hourCycle).toBe(12)
  })

  test("leaves the picker on its 24-hour default when no format is passed", () => {
    act(() => root.render(<Harness />))

    expect(picker.props).not.toBeNull()
    expect(picker.props?.hourCycle).toBeUndefined()
  })

  test("stores the expiry in the same millisecond format in 12-hour mode", () => {
    act(() => root.render(<Harness hourCycle={12} />))
    const chosen = new Date(2030, 0, 2, 15, 30)

    act(() => picker.props?.onChange(chosen))

    expect(form.getValues("params.limited_time_offer")).toMatchObject({
      expiration_time_ms: dateToExpirationTimeMs(chosen),
    })
  })
})
