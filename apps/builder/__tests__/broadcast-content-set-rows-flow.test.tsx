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
import type { CardSetChoice } from "@/features/integration-messenger/message-templates/lib/content-sets"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))

const params = (first: string, second: string) => ({
  "body.1": first,
  "body.2": second,
})
const defaultSet = {
  name: "Mặc định",
  isDefault: true,
  params: params("Xin chao", "Value two"),
}
const tetSet = {
  name: "Tết",
  isDefault: false,
  params: params("Chúc mừng", "Năm mới"),
}
const baseTemplate = {
  language: "vi",
  status: "APPROVED",
  parameterFormat: "POSITIONAL",
  components: [
    { type: "BODY", text: "Hi {{1}} {{2}}" },
    {
      type: "BUTTONS",
      buttons: [{ type: "POSTBACK", text: "Go", payload: "go-{{1}}" }],
    },
  ],
}
const baseTemplates = [
  {
    ...baseTemplate,
    id: "promo-a",
    name: "promo",
    contentSets: [defaultSet, tetSet],
    integrationMessenger: { inboxId: "A" },
  },
  {
    ...baseTemplate,
    id: "promo-b",
    name: "promo",
    contentSets: [defaultSet, tetSet],
    integrationMessenger: { inboxId: "B" },
  },
  {
    ...baseTemplate,
    id: "promo-c",
    name: "promo",
    contentSets: [defaultSet],
    integrationMessenger: { inboxId: "C" },
  },
  {
    ...baseTemplate,
    id: "sale-a",
    name: "sale",
    contentSets: [
      {
        name: "Tết",
        isDefault: true,
        params: params("Giảm giá", "Tết này"),
      },
    ],
    integrationMessenger: { inboxId: "A" },
  },
  {
    ...baseTemplate,
    id: "plain-a",
    name: "plain",
    contentSets: null,
    integrationMessenger: { inboxId: "A" },
  },
]
const currentTemplates = () =>
  baseTemplates.map((template) => ({ ...template }))
let messengerTemplates = currentTemplates()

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
const inboxes = ["A", "B", "C"].map((id) => ({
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

type CardTarget = BroadcastTargetRequest & {
  contentSet?: CardSetChoice
  rowOwned?: boolean
  manual?: boolean
}
type FormValues = { inboxIds: string[]; targets: CardTarget[] }

let container: HTMLDivElement | null = null
let root: Root | null = null
let form: UseFormReturn<FormValues> | null = null

/** The create form's own sync of `targets` with the Page multi-select. */
function Harness({
  defaultValues,
  hydratedTargets,
  show,
}: {
  defaultValues: FormValues
  hydratedTargets?: BroadcastTargetRequest[]
  show: boolean
}) {
  const methods = useForm<FormValues>({ defaultValues })
  form = methods
  return (
    <FormProvider {...methods}>
      <SyncTargets />
      <ContentSetRowsProvider enabled={show} hydratedTargets={hydratedTargets}>
        {show && (
          <>
            <MessengerContentSetRowPicker />
            <div data-testid="pages-field" />
            <BroadcastTemplateTargets
              channel="messenger"
              hydratedTargets={hydratedTargets}
            />
          </>
        )}
      </ContentSetRowsProvider>
    </FormProvider>
  )
}

function SyncTargets() {
  const inboxIds = (useWatch({ name: "inboxIds" }) ?? []) as string[]
  useSyncTargetsWithInboxIds({ enabled: true, inboxIds })
  return null
}

const mount = (props: {
  defaultValues?: FormValues
  hydratedTargets?: BroadcastTargetRequest[]
  show?: boolean
}) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  render(props)
}
const render = (props: {
  defaultValues?: FormValues
  hydratedTargets?: BroadcastTargetRequest[]
  show?: boolean
}) =>
  act(() =>
    root?.render(
      <Harness
        defaultValues={props.defaultValues ?? { inboxIds: [], targets: [] }}
        hydratedTargets={props.hydratedTargets}
        show={props.show ?? true}
      />,
    ),
  )

afterEach(() => {
  messengerTemplates = currentTemplates()
  form = null
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

const targets = () => form?.getValues("targets") ?? []
const inboxIdsNow = () => form?.getValues("inboxIds") ?? []
const targetOf = (inboxId: string) =>
  targets().find((target) => target.inboxId === inboxId)
const templateIds = () => targets().map((target) => target.templateId)

const chooseRow = (label: string) => {
  const select = container?.querySelector(
    '[data-testid="row-select"]',
  ) as HTMLSelectElement
  const option = Array.from(select.options).find((item) =>
    item.textContent?.startsWith(label),
  )
  expect(option, `row option ${label}`).toBeDefined()
  act(() => {
    select.value = option?.value ?? ""
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const rowsShown = () =>
  Array.from(
    container?.querySelectorAll('[data-testid="content-set-row"]') ?? [],
  ).map((row) => row.textContent)
const removeRow = (name: string) =>
  act(() =>
    (
      container?.querySelector(
        `button[aria-label*="removeRow"][aria-label*="${name}"]`,
      ) as HTMLButtonElement
    ).click(),
  )
const click = (testId: string) =>
  act(() =>
    (
      container?.querySelector(`[data-testid="${testId}"]`) as HTMLElement
    ).click(),
  )
const dialog = () =>
  container?.querySelector('[data-testid="replace-dialog"]') ?? null
const typeIn = (inboxId: string, index: number, value: string) => {
  const input = container?.querySelector(
    `[data-testid="targets.${inboxIdsNow().indexOf(inboxId)}.templateData.body.${index}"]`,
  ) as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const shownValues = (inboxId: string) =>
  [0, 1].map(
    (index) =>
      (
        container?.querySelector(
          `[data-testid="targets.${inboxIdsNow().indexOf(inboxId)}.templateData.body.${index}"]`,
        ) as HTMLInputElement | null
      )?.value,
  )

const PROMO_TET = "promo (vi) · Tết"
const SALE_TET = "sale (vi) · Tết"
const TET_VALUES = ["Chúc mừng", "Năm mới"]
const SALE_VALUES = ["Giảm giá", "Tết này"]

describe("choosing content set rows on a new broadcast", () => {
  test("lists every template and set pair with its Page count", () => {
    mount({})

    const select = container?.querySelector(
      '[data-testid="row-select"]',
    ) as HTMLSelectElement
    expect(
      Array.from(select.options).map((option) => option.textContent),
    ).toEqual([
      "-",
      'promo (vi) · Mặc định · messenger.messageTemplate.contentSets.broadcast.usagePages {"count":3}',
      'promo (vi) · Tết · messenger.messageTemplate.contentSets.broadcast.usagePages {"count":2}',
      'sale (vi) · Tết · messenger.messageTemplate.contentSets.broadcast.usagePages {"count":1}',
    ])
  })

  test("a row adds its Pages, selects the template on each card and fills the set", () => {
    mount({})

    chooseRow(PROMO_TET)

    expect(inboxIdsNow()).toEqual(["A", "B"])
    expect(templateIds()).toEqual(["promo-a", "promo-b"])
    expect(shownValues("A")).toEqual(TET_VALUES)
    expect(shownValues("B")).toEqual(TET_VALUES)
    expect(targetOf("A")).toMatchObject({ rowOwned: true, manual: false })
    expect(rowsShown()).toHaveLength(1)
  })

  test("a later row replaces an earlier one on a shared Page, and removing it falls back", () => {
    mount({})
    chooseRow(PROMO_TET)

    chooseRow(SALE_TET)

    expect(inboxIdsNow()).toEqual(["A", "B"])
    expect(templateIds()).toEqual(["sale-a", "promo-b"])
    expect(shownValues("A")).toEqual(SALE_VALUES)

    removeRow("sale")

    expect(templateIds()).toEqual(["promo-a", "promo-b"])
    expect(shownValues("A")).toEqual(TET_VALUES)
    expect(rowsShown()).toHaveLength(1)
  })

  test("removing a row removes only the Pages it added, never a Page chosen by hand", () => {
    mount({
      defaultValues: { inboxIds: ["B"], targets: [{ inboxId: "B" }] },
    })

    chooseRow(PROMO_TET)
    expect(inboxIdsNow()).toEqual(["B", "A"])
    expect(targetOf("B")).toMatchObject({ templateId: "promo-b" })
    expect(targetOf("B")?.rowOwned).not.toBe(true)

    removeRow("promo")

    expect(inboxIdsNow()).toEqual(["B"])
    expect(targetOf("B")).toMatchObject({ templateId: "promo-b" })
  })

  test("a Page removed by hand comes back only through a newly chosen row", () => {
    mount({})
    chooseRow(PROMO_TET)

    act(() => form?.setValue("inboxIds", ["A"]))
    expect(inboxIdsNow()).toEqual(["A"])

    chooseRow(SALE_TET)
    expect(inboxIdsNow()).toEqual(["A"])

    removeRow("promo")
    chooseRow(PROMO_TET)
    expect(inboxIdsNow()).toEqual(["A", "B"])
  })
})

describe("hand-edited cards", () => {
  test("typing marks the card, and a row that would replace it asks first", () => {
    mount({})
    chooseRow(PROMO_TET)
    typeIn("A", 0, "typed")
    expect(targetOf("A")?.manual).toBe(true)

    chooseRow(SALE_TET)

    expect(dialog()?.getAttribute("data-count")).toBe("1")
    expect(templateIds()).toEqual(["promo-a", "promo-b"])
    expect(rowsShown()).toHaveLength(1)

    click("replace-cancel")
    expect(dialog()).toBeNull()
    expect(templateIds()).toEqual(["promo-a", "promo-b"])
    expect(shownValues("A")[0]).toBe("typed")

    chooseRow(SALE_TET)
    click("replace-confirm")
    expect(dialog()).toBeNull()
    expect(templateIds()).toEqual(["sale-a", "promo-b"])
    expect(shownValues("A")).toEqual(SALE_VALUES)
    expect(targetOf("A")?.manual).toBe(false)
  })

  test("removing a row that added a hand-edited Page asks, and cancel keeps everything", () => {
    mount({})
    chooseRow(PROMO_TET)
    typeIn("B", 1, "typed")

    removeRow("promo")

    expect(dialog()?.getAttribute("data-count")).toBe("1")
    expect(inboxIdsNow()).toEqual(["A", "B"])
    click("replace-cancel")
    expect(inboxIdsNow()).toEqual(["A", "B"])
    expect(rowsShown()).toHaveLength(1)

    removeRow("promo")
    click("replace-confirm")
    expect(inboxIdsNow()).toEqual([])
    expect(rowsShown()).toHaveLength(0)
  })

  test("asks again when the affected card changed while the question was open", () => {
    mount({})
    chooseRow(PROMO_TET)
    typeIn("A", 0, "typed")
    chooseRow(SALE_TET)
    expect(dialog()?.getAttribute("data-count")).toBe("1")

    typeIn("A", 1, "typed again")
    click("replace-confirm")

    expect(dialog()?.getAttribute("data-count")).toBe("1")
    expect(templateIds()).toEqual(["promo-a", "promo-b"])

    click("replace-confirm")
    expect(dialog()).toBeNull()
    expect(templateIds()).toEqual(["sale-a", "promo-b"])
  })

  test("a manual template pick uses the template's default set and marks the card", () => {
    mount({
      defaultValues: { inboxIds: ["A"], targets: [{ inboxId: "A" }] },
    })

    const select = container?.querySelector(
      '[data-testid="targets.0.templateId"]',
    ) as HTMLSelectElement
    act(() => {
      select.value = "promo-a"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(shownValues("A")).toEqual(["Xin chao", "Value two"])
    expect(targetOf("A")).toMatchObject({ templateId: "promo-a", manual: true })
  })

  test("seeding by the controller never marks a card, only a change from the user does", () => {
    mount({})
    chooseRow(PROMO_TET)
    click("card-set-tet")

    expect(targetOf("B")?.manual).toBe(false)

    typeIn("B", 0, "x")
    expect(targetOf("B")?.manual).toBe(true)
  })

  test("labels the card, and restore puts its set back", () => {
    mount({})
    chooseRow(PROMO_TET)
    expect(container?.textContent).toContain("broadcast.autoFilled")

    typeIn("A", 0, "typed")
    expect(container?.textContent).toContain("broadcast.edited")

    const restore = Array.from(
      container?.querySelectorAll("button") ?? [],
    ).find((button) => button.textContent?.includes("broadcast.restore"))
    act(() => restore?.click())

    expect(shownValues("A")).toEqual(TET_VALUES)
    expect(container?.textContent).not.toContain("broadcast.edited")
    expect(targetOf("A")?.manual).toBe(false)
  })

  test("a card's own set choice rewrites its values, and a row change that replaces it asks", () => {
    mount({})
    chooseRow(PROMO_TET)

    click("card-set-default")
    expect(shownValues("A")).toEqual(["Xin chao", "Value two"])
    expect(targetOf("A")).toMatchObject({
      contentSet: { kind: "templateDefault" },
      manual: true,
    })

    chooseRow(SALE_TET)

    expect(dialog()?.getAttribute("data-count")).toBe("1")
  })
})

const pickOnCard = (inboxId: string, templateId: string) => {
  const select = container?.querySelector(
    `[data-testid="targets.${inboxIdsNow().indexOf(inboxId)}.templateId"]`,
  ) as HTMLSelectElement
  act(() => {
    select.value = templateId
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

describe("the content set picker", () => {
  test("renders before the Pages field", () => {
    mount({})

    const order = Array.from(
      container?.querySelectorAll('section, [data-testid="pages-field"]') ?? [],
    ).map((element) => element.tagName)

    expect(order).toEqual(["SECTION", "DIV"])
  })
})

describe("the card status", () => {
  test("sits in the card header, next to the Page name", () => {
    mount({})
    chooseRow(PROMO_TET)

    const header = container?.querySelector('[data-slot="card-header"]')
    expect(header?.textContent).toContain("Page A")
    expect(header?.textContent).toContain("broadcast.autoFilled")

    typeIn("A", 0, "typed")

    const edited = container?.querySelector('[data-slot="card-header"]')
    expect(edited?.textContent).toContain("broadcast.edited")
    expect(edited?.textContent).toContain("broadcast.restore")
    expect(
      container?.querySelector('[data-slot="card-content"]')?.textContent,
    ).not.toContain("broadcast.edited")
  })
})

const restoreAllButton = () =>
  Array.from(container?.querySelectorAll("button") ?? []).find((button) =>
    button.textContent?.includes("broadcast.restoreAll"),
  )

describe("restoring every edited card", () => {
  test("shows only when a card is edited, with the count", () => {
    mount({})
    chooseRow(PROMO_TET)
    expect(restoreAllButton()).toBeUndefined()

    typeIn("A", 0, "typed")
    expect(restoreAllButton()?.textContent).toContain('"count":1')

    typeIn("B", 1, "typed")
    expect(restoreAllButton()?.textContent).toContain('"count":2')
  })

  test("puts every edited card back to its set and leaves the others alone", () => {
    mount({})
    chooseRow(PROMO_TET)
    chooseRow(SALE_TET)
    typeIn("A", 0, "typed")
    typeIn("B", 0, "typed")
    const before = targetOf("B")
    expect(restoreAllButton()?.textContent).toContain('"count":2')

    act(() => restoreAllButton()?.click())

    // A follows the later row (sale), B its own row.
    expect(shownValues("A")).toEqual(SALE_VALUES)
    expect(shownValues("B")).toEqual(TET_VALUES)
    expect(targetOf("A")?.manual).toBe(false)
    expect(targetOf("B")?.manual).toBe(false)
    expect(restoreAllButton()).toBeUndefined()
    expect(before?.manual).toBe(true)
  })

  test("does not touch a card that was not edited", () => {
    mount({})
    chooseRow(PROMO_TET)
    typeIn("A", 0, "typed")
    const untouched = targetOf("B")

    act(() => restoreAllButton()?.click())

    expect(targetOf("B")).toEqual(untouched)
    expect(shownValues("A")).toEqual(TET_VALUES)
  })
})

describe("a manual template pick", () => {
  test("a first pick seeds the template's buttons", () => {
    mount({ defaultValues: { inboxIds: ["A"], targets: [{ inboxId: "A" }] } })

    pickOnCard("A", "promo-a")

    expect(targetOf("A")?.buttons).toEqual([
      expect.objectContaining({ label: "Go", flowId: "" }),
    ])
  })

  test("switching to another template drops the flows bound to the old buttons", () => {
    mount({
      defaultValues: {
        inboxIds: ["A"],
        targets: [
          {
            inboxId: "A",
            templateId: "promo-a",
            buttons: [{ id: "old", label: "Go", flowId: "flow-1" }],
          },
        ],
      },
    })

    pickOnCard("A", "sale-a")

    expect(targetOf("A")?.templateId).toBe("sale-a")
    expect(targetOf("A")?.buttons).toEqual([
      expect.objectContaining({ label: "Go", flowId: "" }),
    ])
    expect(targetOf("A")?.buttons?.[0]?.id).not.toBe("old")
  })
})

describe("a Page added by hand while a row covers it", () => {
  test("takes the row's template and values, and stays the user's Page", () => {
    mount({})
    chooseRow(PROMO_TET)
    act(() => form?.setValue("inboxIds", ["A"]))
    expect(inboxIdsNow()).toEqual(["A"])

    act(() => form?.setValue("inboxIds", ["A", "B"]))

    expect(targetOf("B")).toMatchObject({
      templateId: "promo-b",
      manual: false,
    })
    expect(targetOf("B")?.rowOwned).not.toBe(true)
    expect(shownValues("B")).toEqual(TET_VALUES)

    removeRow("promo")
    expect(inboxIdsNow()).toEqual(["B"])
  })

  test("a Page no row covers stays blank", () => {
    mount({})
    chooseRow(PROMO_TET)

    act(() => form?.setValue("inboxIds", ["A", "B", "C"]))

    expect(targetOf("C")).toEqual({ inboxId: "C" })
  })
})

describe("a reopened draft", () => {
  const saved: BroadcastTargetRequest[] = [
    {
      inboxId: "A",
      templateId: "promo-a",
      templateData: { body: [{ text: "mine" }, { text: "own" }] },
    },
  ]

  test("starts with no rows, keeps its values and changes nothing by itself", () => {
    mount({
      defaultValues: { inboxIds: ["A"], targets: saved },
      hydratedTargets: saved,
    })

    expect(rowsShown()).toHaveLength(0)
    expect(shownValues("A")).toEqual(["mine", "own"])
    expect(targets()).toEqual(saved)
  })

  test("a row that would replace one of its cards asks first", () => {
    mount({
      defaultValues: { inboxIds: ["A"], targets: saved },
      hydratedTargets: saved,
    })

    chooseRow(PROMO_TET)

    expect(dialog()?.getAttribute("data-count")).toBe("1")
    expect(shownValues("A")).toEqual(["mine", "own"])
    click("replace-confirm")
    expect(shownValues("A")).toEqual(TET_VALUES)
    expect(inboxIdsNow()).toEqual(["A", "B"])
  })
})

describe("leaving the Messenger template mode and refetching", () => {
  test("leaving clears the rows and the card state; the Pages stay as plain Pages", () => {
    mount({})
    chooseRow(PROMO_TET)
    typeIn("A", 0, "typed")
    expect(rowsShown()).toHaveLength(1)

    render({ show: false, defaultValues: { inboxIds: [], targets: [] } })
    render({ show: true, defaultValues: { inboxIds: [], targets: [] } })

    expect(rowsShown()).toHaveLength(0)
    expect(inboxIdsNow()).toEqual(["A", "B"])
    expect(targets().every((target) => !("rowOwned" in target))).toBe(true)
    expect(targets().every((target) => !("manual" in target))).toBe(true)
    expect(targetOf("A")?.templateId).toBe("promo-a")
  })

  test("a refetch never changes the targets, and a row that vanished shows as unavailable", () => {
    mount({})
    chooseRow(PROMO_TET)
    const before = JSON.stringify(targets())

    messengerTemplates = currentTemplates().map((template) => ({
      ...template,
      contentSets: template.contentSets?.filter(
        (set) => set.name !== "Tết",
      ) as typeof template.contentSets,
    }))
    render({})

    expect(JSON.stringify(targets())).toBe(before)
    expect(rowsShown()[0]).toContain("rowUnavailable")
  })
})
