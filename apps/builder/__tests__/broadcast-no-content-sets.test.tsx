import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  FormProvider,
  type UseFormReturn,
  useController,
  useForm,
  useFormContext,
  useWatch,
} from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import { BroadcastTemplateTargets } from "@/features/broadcasts/components/broadcast-template-targets"
import { ContentSetRowsProvider } from "@/features/broadcasts/components/content-set-rows-controller"
import { MessengerContentSetRowPicker } from "@/features/broadcasts/components/messenger-content-set-row-picker"
import { useSyncTargetsWithInboxIds } from "@/features/broadcasts/lib/use-sync-targets-with-inbox-ids"
import type { BroadcastTargetRequest } from "@/features/broadcasts/schema/action"
import { broadcastTargetSchema } from "@/features/broadcasts/schema/action"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))

const baseTemplate = {
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [{ type: "BODY", text: "Hi {{1}} {{2}}" }],
}
const withSets = [
  {
    name: "Mặc định",
    isDefault: true,
    params: { "body.1": "Xin chao", "body.2": "Value two" },
  },
]
// Templates with no set anywhere (the broadcast as it was before content sets).
const plainTemplates = [
  {
    ...baseTemplate,
    id: "11",
    name: "plain",
    contentSets: null,
    integrationMessenger: { inboxId: "1" },
  },
  {
    ...baseTemplate,
    id: "12",
    name: "plain",
    contentSets: null,
    integrationMessenger: { inboxId: "2" },
  },
]
// Page A also has a template with sets, so the picker exists, but not on `11`.
const mixedTemplates = [
  ...plainTemplates,
  {
    ...baseTemplate,
    id: "13",
    name: "sets",
    contentSets: withSets,
    integrationMessenger: { inboxId: "1" },
  },
]
let messengerTemplates: typeof mixedTemplates = plainTemplates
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
const inboxes = ["1", "2", "3"].map((id) => ({
  id,
  name: `Page ${id}`,
  channel: "messenger",
  status: "connected",
}))
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxList: () => inboxes,
}))
vi.mock("@chatbotx.io/ui/components/form/combobox-field", () => ({
  ComboboxField: ({
    name,
    options,
    triggerValueChange,
  }: {
    name: string
    options: { label: string; value: string }[]
    triggerValueChange?: (value: string) => void
  }) => {
    const { field } = useController({ name })
    return (
      <select
        data-testid={name}
        onChange={(event) => {
          field.onChange(event.target.value)
          triggerValueChange?.(event.target.value)
        }}
        value={field.value ?? ""}
      >
        <option value="">-</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    )
  },
}))
// The picker's select as a native one.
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
// Like the real editors: the form value is read when the form mounts, and the
// user types into an input.
/** An editor field: the user's typing reaches the form through `field.onChange`. */
function UserInput(props: { name: string; initial: string; testId: string }) {
  const { field } = useController({ name: props.name })
  return (
    <input
      data-testid={props.testId}
      defaultValue={props.initial}
      onChange={(event) => field.onChange(event.target.value)}
    />
  )
}

vi.mock(
  "@/features/integration-messenger/message-templates/components/template-params-form",
  () => ({
    MessengerTemplateParamsForm: ({ parentName }: { parentName: string }) => {
      const { getValues } = useFormContext()
      const [initial] = useState(
        () => (getValues(`${parentName}.body`) ?? []) as { text?: string }[],
      )
      return (
        <>
          {[0, 1].map((index) => (
            <UserInput
              initial={initial[index]?.text ?? ""}
              key={index}
              name={`${parentName}.body.${index}.text`}
              testId={`${parentName}.body.${index}`}
            />
          ))}
        </>
      )
    },
  }),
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
vi.mock("@/features/broadcasts/components/content-set-select", () => ({
  ContentSetSelect: ({
    onChange,
  }: {
    onChange: (value: string | undefined) => void
  }) => (
    <>
      <button
        data-testid="card-set-default"
        onClick={() => onChange(undefined)}
        type="button"
      />
      <button
        data-testid="card-set-tet"
        onClick={() => onChange("Tết")}
        type="button"
      />
    </>
  ),
}))
vi.mock(
  "@/features/broadcasts/components/messenger-broadcast-flow-buttons",
  () => ({ MessengerBroadcastFlowButtons: () => null }),
)
vi.mock("@/features/broadcasts/components/replace-edited-dialog", () => ({
  ReplaceEditedDialog: ({
    open,
    editedCount,
    onConfirm,
    onCancel,
  }: {
    open: boolean
    editedCount: number
    onConfirm: () => void
    onCancel: () => void
  }) =>
    open ? (
      <div data-count={editedCount} data-testid="replace-dialog">
        <button
          data-testid="replace-confirm"
          onClick={onConfirm}
          type="button"
        />
        <button data-testid="replace-cancel" onClick={onCancel} type="button" />
      </div>
    ) : null,
}))

type FormValues = {
  inboxIds: string[]
  targets: (BroadcastTargetRequest & Record<string, unknown>)[]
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
    defaultValues: {
      inboxIds: ["1", "2"],
      targets: [{ inboxId: "1" }, { inboxId: "2" }],
    },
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

const mount = (templates: typeof mixedTemplates) => {
  messengerTemplates = templates
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(<Harness />))
}

afterEach(() => {
  messengerTemplates = plainTemplates
  form = null
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const pick = (index: number, templateId: string) => {
  const select = container?.querySelector(
    `[data-testid="targets.${index}.templateId"]`,
  ) as HTMLSelectElement
  act(() => {
    select.value = templateId
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const has = (testId: string) =>
  container?.querySelector(`[data-testid="${testId}"]`) !== null
const inputs = (index: number) =>
  [0, 1].map(
    (position) =>
      (
        container?.querySelector(
          `[data-testid="targets.${index}.templateData.body.${position}"]`,
        ) as HTMLInputElement
      ).value,
  )

describe("a broadcast whose templates have no content sets", () => {
  test("shows no content set picker and no restore all", () => {
    mount(plainTemplates)

    expect(has("row-select")).toBe(false)
    expect(container?.textContent).not.toContain("pickerLabel")
    expect(container?.textContent).not.toContain("restoreAll")
  })

  test("choosing Pages and templates by hand works, with blank fields and no set controls", () => {
    mount(plainTemplates)

    pick(0, "11")
    pick(1, "12")

    expect(
      form?.getValues("targets").map((target) => target.templateId),
    ).toEqual(["11", "12"])
    expect(inputs(0)).toEqual(["", ""])
    expect(inputs(1)).toEqual(["", ""])
    expect(has("card-set-default")).toBe(false)
    // No status at all, as before content sets existed.
    const text = container?.textContent ?? ""
    for (const absent of [
      "broadcast.remaining",
      "broadcast.autoFilled",
      "broadcast.edited",
      "broadcast.restore",
      "broadcast.setMissing",
    ]) {
      expect(text).not.toContain(absent)
    }
  })

  test("typing keeps the card without a set badge, and restore all stays hidden", () => {
    mount(plainTemplates)
    pick(0, "11")
    const input = container?.querySelector(
      '[data-testid="targets.0.templateData.body.0"]',
    ) as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "typed")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

    const text = container?.textContent ?? ""
    expect(text).not.toContain("broadcast.edited")
    expect(text).not.toContain("broadcast.restore")
  })

  test("the submitted targets have the shape they had before content sets", () => {
    mount(plainTemplates)
    pick(0, "11")
    pick(1, "12")

    const submitted = (form?.getValues("targets") ?? []).map((target) =>
      broadcastTargetSchema.parse(target),
    )

    expect(submitted.map((target) => Object.keys(target).sort())).toEqual([
      ["buttons", "inboxId", "templateData", "templateId"],
      ["buttons", "inboxId", "templateData", "templateId"],
    ])
    expect(submitted[0]).toMatchObject({
      inboxId: "1",
      templateId: "11",
      buttons: [],
    })
  })
})

describe("a template without sets on a Page whose other template has sets", () => {
  test("its card has no Set select and no content sets badge", () => {
    mount(mixedTemplates)
    expect(has("row-select")).toBe(true)

    pick(0, "11")

    expect(has("card-set-default")).toBe(false)
    const header = container?.querySelector('[data-slot="card-header"]')
    expect(header?.textContent).not.toContain("broadcast.autoFilled")
    expect(header?.textContent).not.toContain("broadcast.edited")
    expect(header?.textContent).not.toContain("broadcast.restore")
    expect(inputs(0)).toEqual(["", ""])
  })
})
