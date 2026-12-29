import {
  applyMessengerTemplateParameterValues,
  flattenMessengerTemplateParams,
  type MessengerTemplateComponent,
  type MessengerTemplateParams,
} from "@chatbotx.io/flow-config"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  FormProvider,
  type UseFormReturn,
  useForm,
  useFormContext,
} from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { MessengerTemplateParamsForm } from "@/features/integration-messenger/message-templates/components/template-params-form"

vi.mock("@/components/tiptap/tiptap-editor-field", () => ({
  TiptapEditorField: ({ name }: { name: string }) => {
    const { register } = useFormContext()
    return <input data-testid={name} {...register(name)} />
  },
}))

type FormValues = { params: MessengerTemplateParams }

// A quick reply before the URL button: the URL button's Meta index (1) is not
// its position among the params' button entries (0).
const components: MessengerTemplateComponent[] = [
  {
    type: "BUTTONS",
    buttons: [
      { type: "QUICK_REPLY", text: "Hi" },
      { type: "URL", text: "Open", url: "https://x.io/{{1}}" },
    ],
  },
]

let root: Root | null = null
let container: HTMLDivElement | null = null
let form: UseFormReturn<FormValues> | null = null

function Harness({ defaultValues }: { defaultValues: FormValues }) {
  form = useForm<FormValues>({ defaultValues })
  return (
    <FormProvider {...form}>
      <MessengerTemplateParamsForm
        components={components}
        parentName="params"
      />
    </FormProvider>
  )
}

const render = (saved: Record<string, string>): HTMLDivElement => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <Harness
        defaultValues={{
          params: applyMessengerTemplateParameterValues(
            components,
            "POSITIONAL",
            saved,
          ).params,
        }}
      />,
    )
  })
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  form = null
})

describe("MessengerTemplateParamsForm URL button after a quick reply", () => {
  test("shows the saved value and writes edits to the entry with the Meta index", () => {
    const el = render({ "button.1": "saved" })

    const input = el.querySelector<HTMLInputElement>(
      '[data-testid="params.button[0].text"]',
    )
    expect(input?.value).toBe("saved")

    act(() => {
      form?.setValue("params.button.0.text", "edited")
    })
    const params = form?.getValues().params as MessengerTemplateParams
    expect(params.button).toHaveLength(1)
    expect(params.button?.[0]).toMatchObject({ index: 1, text: "edited" })
    expect(flattenMessengerTemplateParams(components, params)).toEqual({
      "button.1": "edited",
    })
  })
})
