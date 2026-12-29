// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, type UseFormReturn, useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { ContentSetRowsProvider } from "@/features/broadcasts/components/content-set-rows-controller"
import { MessengerContentSetRowPicker } from "@/features/broadcasts/components/messenger-content-set-row-picker"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
vi.mock("@/features/broadcasts/components/replace-edited-dialog", () => ({
  ReplaceEditedDialog: () => null,
}))

const template = (id: string, name: string, inboxId: string) => ({
  id,
  name,
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: "Hi {{1}}" }],
  contentSets: [
    { name: "Tết", isDefault: true, params: { "body.1": name } },
    { name: "Hè", isDefault: false, params: { "body.1": `${name} hè` } },
  ],
  integrationMessenger: { inboxId },
})
const messengerTemplates = [
  template("a", "alpha", "A"),
  template("b", "beta", "B"),
]
vi.mock(
  "@/features/flows/react-flow/stores/flow-template-store-provider",
  () => ({
    useFlowTemplate: (
      selector: (state: {
        messengerTemplates: typeof messengerTemplates
      }) => unknown,
    ) => selector({ messengerTemplates }),
  }),
)
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxList: () =>
    ["A", "B"].map((id) => ({
      id,
      name: `Page ${id}`,
      channel: "messenger",
      status: "connected",
    })),
}))

let container: HTMLDivElement | null = null
let root: Root | null = null
type FormValues = { inboxIds: string[]; targets: unknown[] }
let form: UseFormReturn<FormValues> | null = null

function Harness() {
  const methods = useForm<FormValues>({
    defaultValues: { inboxIds: [], targets: [] },
  })
  form = methods
  return (
    <FormProvider {...methods}>
      <ContentSetRowsProvider enabled hydratedTargets={undefined}>
        <MessengerContentSetRowPicker />
      </ContentSetRowsProvider>
    </FormProvider>
  )
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  document.body.innerHTML = ""
  form = null
})

describe("the content set picker with the real Select", () => {
  test("picking one row adds exactly that row", async () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root?.render(<Harness />))

    const trigger = container.querySelector(
      '[data-slot="select-trigger"]',
    ) as HTMLElement
    await act(async () => trigger.click())
    const options = Array.from(
      document.body.querySelectorAll<HTMLElement>('[data-slot="select-item"]'),
    )
    expect(options).toHaveLength(4)
    const beta = options.find((option) =>
      option.textContent?.startsWith("beta (vi) · Tết"),
    ) as HTMLElement
    act(() => {
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        beta.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true }),
        )
      }
    })

    const rows = container.querySelectorAll('[data-testid="content-set-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toContain("beta (vi) · Tết")
    expect(form?.getValues("inboxIds")).toEqual(["B"])
  })
})
