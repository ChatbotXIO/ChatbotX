// @vitest-environment jsdom

import "./helpers/tiptap-jsdom-shims"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  FormProvider,
  type UseFormReturn,
  useForm,
  useWatch,
} from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { BroadcastTemplateTargets } from "@/features/broadcasts/components/broadcast-template-targets"
import { ContentSetRowsProvider } from "@/features/broadcasts/components/content-set-rows-controller"
import { MessengerContentSetRowPicker } from "@/features/broadcasts/components/messenger-content-set-row-picker"
import { useSyncTargetsWithInboxIds } from "@/features/broadcasts/lib/use-sync-targets-with-inbox-ids"
import type { BroadcastTargetRequest } from "@/features/broadcasts/schema/action"
import { settle, typeInto, unmountEditors } from "./helpers/tiptap-jsdom"

vi.mock("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key
    t.has = () => false
    return t
  },
}))
vi.mock("@/components/tiptap/use-prompt-variable-options", () => ({
  usePromptVariableOptions: () => [
    { label: "Amount", value: "amount", group: "Fields" },
  ],
}))

const promo = (id: string, inboxId: string) => ({
  id,
  name: "promo",
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: "Hi {{1}} {{2}}" }],
  contentSets: [
    {
      name: "Tết",
      isDefault: true,
      params: { "body.1": "Chúc mừng", "body.2": "Năm mới" },
    },
  ],
  integrationMessenger: { inboxId },
})
const messengerTemplates = [promo("promo-a", "A"), promo("promo-b", "B")]

vi.mock(
  "@/features/flows/react-flow/stores/flow-template-store-provider",
  () => ({
    useFlowTemplate: (
      selector: (state: {
        whatsappTemplates: never[]
        messengerTemplates: typeof messengerTemplates
      }) => unknown,
    ) => selector({ whatsappTemplates: [], messengerTemplates }),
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
vi.mock("@chatbotx.io/ui/components/form/combobox-field", () => ({
  ComboboxField: () => null,
}))
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({
    items,
    onValueChange,
  }: {
    items: { value: string; label: string }[]
    onValueChange: (value: string) => void
  }) => (
    <select
      data-testid="row-select"
      onChange={(event) => onValueChange(event.target.value)}
      value=""
    >
      <option value="">-</option>
      {items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
}))
vi.mock("@/features/broadcasts/components/content-set-select", () => ({
  ContentSetSelect: () => null,
}))
vi.mock("@/features/broadcasts/components/replace-edited-dialog", () => ({
  ReplaceEditedDialog: () => null,
}))
vi.mock(
  "@/features/broadcasts/components/messenger-broadcast-flow-buttons",
  () => ({ MessengerBroadcastFlowButtons: () => null }),
)
vi.mock(
  "@/features/integration-messenger/message-templates/components/template-preview",
  () => ({ MessengerTemplatePreview: () => null }),
)
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/template-params-form",
  () => ({ TemplateParamsForm: () => null }),
)
vi.mock(
  "@/features/integration-whatsapp/message-templates/components/template-preview",
  () => ({ TemplatePreview: () => null }),
)

type FormValues = {
  inboxIds: string[]
  targets: (BroadcastTargetRequest & { manual?: boolean })[]
}
let container: HTMLDivElement | null = null
let root: Root | null = null
let form: UseFormReturn<FormValues> | null = null

function SyncTargets() {
  const inboxIds = (useWatch({ name: "inboxIds" }) ?? []) as string[]
  useSyncTargetsWithInboxIds({ enabled: true, inboxIds })
  return null
}

function Harness() {
  const methods = useForm<FormValues>({
    defaultValues: { inboxIds: [], targets: [] },
  })
  form = methods
  return (
    <FormProvider {...methods}>
      <SyncTargets />
      <ContentSetRowsProvider enabled hydratedTargets={undefined}>
        <MessengerContentSetRowPicker />
        <BroadcastTemplateTargets channel="messenger" />
      </ContentSetRowsProvider>
    </FormProvider>
  )
}

afterEach(async () => {
  form = null
  await unmountEditors(() => act(() => root?.unmount()))
  container?.remove()
  container = null
  root = null
})

const manualOf = (inboxId: string) =>
  form?.getValues("targets").find((target) => target.inboxId === inboxId)
    ?.manual
const editables = () =>
  Array.from(
    container?.querySelectorAll<HTMLElement>("[contenteditable]") ?? [],
  )

const mountWithRow = async () => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(<Harness />))
  const select = container.querySelector(
    '[data-testid="row-select"]',
  ) as HTMLSelectElement
  act(() => {
    select.value = select.options[1]?.value ?? ""
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await settle()
}

describe("hand edits in the real editor", () => {
  test("seeding the editors does not mark a card", async () => {
    await mountWithRow()

    expect(editables()).toHaveLength(4)
    expect(manualOf("A")).toBe(false)
    expect(manualOf("B")).toBe(false)
  })

  test("typing marks only that card", async () => {
    await mountWithRow()

    await typeInto(editables()[2] as HTMLElement, "typed")

    expect(manualOf("B")).toBe(true)
    expect(manualOf("A")).toBe(false)
  })

  test("a variable chosen from the toolbar marks the card", async () => {
    await mountWithRow()
    const trigger = container?.querySelector(
      '[data-slot="popover-trigger"]',
    ) as HTMLElement
    await act(async () => trigger.click())
    await settle()
    const option = Array.from(
      document.body.querySelectorAll<HTMLElement>(
        '[data-slot="popover-content"] button',
      ) ?? [],
    ).find((button) => button.textContent === "Amount") as HTMLElement

    await act(async () => option.click())
    await settle()

    expect(manualOf("A")).toBe(true)
    expect(manualOf("B")).toBe(false)
  })
})
