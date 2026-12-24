import { zodResolver } from "@hookform/resolvers/zod"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, describe, expect, test, vi } from "vitest"
import z from "zod"
import { MessagesConditionEditor } from "@/features/webhooks/messages-condition-editor"
import { messagesCondition } from "@/features/webhooks/schema/messages-condition"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}|${JSON.stringify(values)}` : key,
  useFormatter: () => ({ list: (items: string[]) => items.join("+") }),
}))

const inboxes = [
  { id: "1", name: "Shop", channel: "whatsapp", status: "connected" },
  { id: "2", name: "Page", channel: "messenger", status: "connected" },
  { id: "3", name: "Old", channel: "telegram", status: "disconnected" },
]
vi.mock("@/features/inboxes/provider/inbox-hook", () => ({
  useInboxListState: () => ({ inboxes, status: "success" }),
}))

const pickerArgs = vi.hoisted(() => ({
  calls: [] as { inboxes: { id: string }[]; chosenIds: string[] }[],
}))
vi.mock("@/features/inboxes/hooks/use-inbox-picker", () => ({
  useInboxPicker: (args: {
    inboxes: { id: string }[]
    chosenIds: string[]
  }) => {
    pickerArgs.calls.push(args)
    return { options: [] }
  },
}))

// The shared fields are stubbed to plain markup: this test is about the card's own rules.
const multiSelectProps = vi.hoisted(() => ({
  byName: {} as Record<string, object>,
}))
vi.mock("@chatbotx.io/ui/components/form/multi-select-field", () => ({
  MultiSelectField: (props: { name: string }) => {
    multiSelectProps.byName[props.name] = props
    return <div data-testid={props.name} />
  },
}))
vi.mock("@chatbotx.io/ui/components/form/radio-group-field", () => ({
  RadioGroupField: () => <div data-testid="scope" />,
}))

let root: Root | null = null
let container: HTMLDivElement | null = null
let formValues: () => Record<string, unknown> = () => ({})
let inboxIdsError: () => { type?: string } | undefined = () => undefined

type MessagesConditionValue = z.input<typeof messagesCondition>["value"]

function Harness({ value }: { value: MessagesConditionValue }) {
  const form = useForm({
    defaultValues: { conditions: [{ type: "messages", value }] },
    resolver: zodResolver(z.object({ conditions: z.array(messagesCondition) })),
  })
  formValues = () => form.getValues() as Record<string, unknown>
  inboxIdsError = () => form.getFieldState("conditions.0.value.inboxIds").error
  return (
    <FormProvider {...form}>
      <MessagesConditionEditor parentName="conditions.0" />
    </FormProvider>
  )
}

const render = (value: MessagesConditionValue) => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(<Harness value={value} />))
  return container
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  pickerArgs.calls = []
  multiSelectProps.byName = {}
})

const summary = (el: HTMLElement) =>
  el.querySelector("[data-testid=messages-condition-summary]")?.textContent

describe("MessagesConditionEditor", () => {
  test("all inboxes: no inbox select, summary says later inboxes are included", () => {
    const el = render({
      events: ["received", "failed"],
      inboxScope: "all",
      inboxIds: [],
    })

    expect(
      el.querySelector("[data-testid='conditions.0.value.inboxIds']"),
    ).toBeNull()
    expect(summary(el)).toContain("webhooks.messages.summary.all")
    expect(summary(el)).toContain(
      "webhooks.messages.events.received+webhooks.messages.events.failed",
    )
  })

  test("selected inboxes: shows the select without an all-selected label, and counts them", () => {
    const el = render({
      events: ["sent"],
      inboxScope: "selected",
      inboxIds: ["1", "2"],
    })

    expect(
      el.querySelector("[data-testid='conditions.0.value.inboxIds']"),
    ).not.toBeNull()
    expect(
      multiSelectProps.byName["conditions.0.value.inboxIds"],
    ).not.toHaveProperty("allSelectedLabel")
    expect(summary(el)).toContain("webhooks.messages.summary.selected")
    expect(summary(el)).toContain('"count":2')
  })

  test("keeps an already-chosen disconnected inbox in the picker, drops other disconnected ones", () => {
    render({ events: ["sent"], inboxScope: "selected", inboxIds: ["3"] })

    const offered = pickerArgs.calls.at(-1)?.inboxes.map((inbox) => inbox.id)
    expect(offered).toEqual(["1", "2", "3"])

    pickerArgs.calls = []
    act(() => root?.unmount())
    container?.remove()
    render({ events: ["sent"], inboxScope: "selected", inboxIds: ["1"] })
    expect(pickerArgs.calls.at(-1)?.inboxes.map((inbox) => inbox.id)).toEqual([
      "1",
      "2",
    ])
  })

  test("no summary while selected scope has no inbox yet", () => {
    const el = render({
      events: ["sent"],
      inboxScope: "selected",
      inboxIds: [],
    })
    expect(summary(el)).toBeUndefined()
  })

  test("selected scope with no inbox chosen shows the inboxes field error at once", async () => {
    render({ events: ["sent"], inboxScope: "selected", inboxIds: [] })
    await act(() => Promise.resolve())

    expect(inboxIdsError()).toMatchObject({ type: "too_small" })
  })

  test("all scope has no inboxes field error", async () => {
    render({ events: ["sent"], inboxScope: "all", inboxIds: [] })
    await act(() => Promise.resolve())

    expect(inboxIdsError()).toBeUndefined()
  })

  test("leaving 'only selected' drops the ids (the schema refuses ids with all)", () => {
    render({ events: ["sent"], inboxScope: "all", inboxIds: ["1"] })
    const value = (
      formValues().conditions as { value: { inboxIds: string[] } }[]
    )[0].value
    expect(value.inboxIds).toEqual([])
  })

  test("read hint names only the selected channels that report reads; none when none do", () => {
    const el = render({
      events: ["read"],
      inboxScope: "selected",
      inboxIds: ["2"],
    })
    expect(el.textContent).toContain("webhooks.messages.receipts.read.none")

    act(() => root?.unmount())
    container?.remove()
    const el2 = render({
      events: ["read"],
      inboxScope: "selected",
      inboxIds: ["1", "2"],
    })
    expect(el2.textContent).toContain("webhooks.messages.receipts.read.some")
    expect(el2.textContent).toContain("fields.whatsapp.label")
    expect(el2.textContent).not.toContain("fields.messenger.label")
  })
})
