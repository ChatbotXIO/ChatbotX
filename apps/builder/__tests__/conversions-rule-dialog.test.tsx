// @vitest-environment jsdom

import type { ReactNode } from "react"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Options = { onSuccess: (args: { data?: unknown }) => void }

const mocks = vi.hoisted(() => ({
  calls: [] as { action: string; options: Options }[],
  execute: new Map<string, ReturnType<typeof vi.fn>>(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  invalidate: vi.fn(),
  destination: { data: undefined as unknown },
  onSingle: { value: null as null | ((key: string) => void) },
  onChosen: { value: null as null | ((chosen: unknown[]) => void) },
}))

const executeFor = (name: string) => {
  const existing = mocks.execute.get(name)
  if (existing) {
    return existing
  }
  const created = vi.fn()
  mocks.execute.set(name, created)
  return created
}

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    list: (items: string[]) => items.join(", "),
    number: String,
  }),
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@chatbotx.io/ui/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (action: { name: string }, options: Options) => {
    mocks.calls.push({ action: action.name, options })
    return { execute: executeFor(action.name), isPending: false }
  },
}))
vi.mock("@/features/conversions/actions/rule", () => {
  const action = (name: string) => ({ name, bind: () => ({ name }) })
  return {
    createConversionRuleAction: action("create"),
    updateConversionRuleAction: action("update"),
    batchCreateConversionRulesAction: action("batch"),
  }
})
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateRules: () => mocks.invalidate,
  useConversionDestination: () => mocks.destination,
}))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useRuleTriggerLabels: () => ({ data: undefined }),
}))
vi.mock("@/features/conversions/components/rule-apply-to", () => ({
  RuleApplyTo: ({
    onSingleChange,
    onChosenChange,
    onModeChange,
  }: {
    onSingleChange: (key: string) => void
    onChosenChange: (chosen: unknown[]) => void
    onModeChange: (mode: "this" | "choose") => void
  }) => {
    mocks.onSingle.value = onSingleChange
    mocks.onChosen.value = onChosenChange
    return (
      <button onClick={() => onModeChange("choose")} type="button">
        choose mode
      </button>
    )
  },
}))
vi.mock("@/features/conversions/components/rule-trigger-fields", () => ({
  RuleTriggerFields: () => <div>trigger fields</div>,
}))
vi.mock("@/features/conversions/components/rule-value-fields", () => ({
  RuleValueFields: () => <div>value fields</div>,
}))
const { RuleDialog } = await import(
  "@/features/conversions/components/rule-dialog"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()
const updatedAt = new Date("2026-12-01T00:00:00Z")
const stored = {
  id: "7",
  eventType: "purchase",
  trigger: { type: "orderStatus", statuses: ["orderPaid"] },
  valueSource: "orderTotal",
  value: null,
  currency: "USD",
  frequency: "oncePerDay",
  channel: "messenger",
  integrationMessengerId: "201",
  integrationWhatsappId: null,
  integrationInstagramId: null,
  destination: {
    key: "meta:messenger:1",
    kind: "messengerPage",
    name: "Shop A",
  },
  updatedAt,
} as unknown as NonNullable<Parameters<typeof RuleDialog>[0]["rule"]>

describe("the Auto send rule dialog", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.calls = []
    mocks.execute.clear()
    mocks.destination.data = {
      channel: "messenger",
      integrationId: "201",
      name: "Shop A",
    }
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (props: Partial<Parameters<typeof RuleDialog>[0]> = {}) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={access}>
          <RuleDialog onClose={vi.fn()} {...props} />
        </ConversionsAccessProvider>,
      ),
    )
  const named = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(text),
    ) as HTMLButtonElement
  /** The options of the latest render's call of `action`; the batch is called twice a render (the review, then the confirm). */
  const lastOptions = (action: string, fromEnd = 1) =>
    mocks.calls.filter((call) => call.action === action).at(-fromEnd)?.options

  test("a new rule on a chosen destination is created there, with the draft's fields", () => {
    render({ presetDestinationKey: "meta:messenger:1" })

    act(() => named("actions.create").click())

    expect(executeFor("create")).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationKey: "meta:messenger:1",
        eventType: "purchase",
        valueSource: "orderTotal",
      }),
    )
  })

  test("nothing can be created before a destination is picked", () => {
    render()

    expect(named("actions.create").disabled).toBe(true)
  })

  test("the destination of a rule being edited is named by the rule itself", () => {
    render({ rule: stored })

    expect(container.textContent).toContain("Shop A")
    expect(container.textContent).toContain("conversions.kind.messenger")
  })

  test("an edit sends the version the member saw, so a rule changed meanwhile is refused", () => {
    render({ rule: stored })

    act(() => named("actions.save").click())

    expect(executeFor("update")).toHaveBeenCalledWith(
      expect.objectContaining({ id: "7", expectedUpdatedAt: updatedAt }),
    )
  })

  test("a refusal is worded in the member's language and keeps the dialog open", () => {
    const onClose = vi.fn()
    render({ rule: stored, onClose })

    act(() =>
      lastOptions("update")?.onSuccess({
        data: { success: false, refusal: "ruleVersionConflict" },
      }),
    )

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.rule.errors.conflict",
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  test("a saved rule refreshes only the rule lists and closes", () => {
    const onClose = vi.fn()
    render({ rule: stored, onClose })

    act(() =>
      lastOptions("update")?.onSuccess({
        data: { success: true, data: { duplicateWarnings: [] } },
      }),
    )

    expect(mocks.invalidate).toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith("conversions.rule.saved")
    expect(onClose).toHaveBeenCalled()
  })

  test("a rule that duplicates another stays open to say so", () => {
    const onClose = vi.fn()
    render({ rule: stored, onClose })

    act(() =>
      lastOptions("update")?.onSuccess({
        data: { success: true, data: { duplicateWarnings: [{}, {}] } },
      }),
    )

    expect(container.textContent).toContain('"count":2')
    expect(onClose).not.toHaveBeenCalled()
  })

  test("several destinations are reviewed first: nothing is created until the confirm", () => {
    render()
    act(() => named("choose mode").click())
    act(() =>
      mocks.onChosen.value?.([
        { key: "meta:messenger:1", label: "Shop A" },
        { key: "meta:messenger:2", label: "Shop B" },
      ]),
    )

    act(() => named("conversions.rule.apply.review").click())

    expect(executeFor("batch")).toHaveBeenCalledWith({
      rule: expect.objectContaining({ eventType: "purchase" }),
      destinationKeys: ["meta:messenger:1", "meta:messenger:2"],
      dryRun: true,
    })
    expect(executeFor("create")).not.toHaveBeenCalled()
  })

  test("the review names every destination by the name it was picked with", () => {
    render()
    act(() => named("choose mode").click())
    act(() =>
      mocks.onChosen.value?.([{ key: "meta:messenger:1", label: "Shop A" }]),
    )
    act(() => named("conversions.rule.apply.review").click())
    act(() =>
      lastOptions("batch", 2)?.onSuccess({
        data: {
          results: [
            { destinationKey: "meta:messenger:1", status: "wouldCreate" },
            {
              destinationKey: "meta:messenger:9",
              status: "rejected",
              error: { code: "destinationNotConnected", message: "x" },
            },
          ],
        },
      }),
    )

    expect(container.textContent).toContain("Shop A")
    expect(container.textContent).toContain("meta:messenger:9")
    expect(container.textContent).toContain(
      "conversions.rule.apply.rejected.destinationNotConnected",
    )
  })
})
