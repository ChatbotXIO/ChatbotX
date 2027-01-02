// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Options = { onSuccess: () => void; onError: () => void }

const mocks = vi.hoisted(() => ({
  options: null as Options | null,
  execute: vi.fn(),
  bind: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  invalidate: vi.fn(),
  destinationKey: { value: null as string | null },
  setDestinationKey: vi.fn(),
  rules: {
    value: {} as Record<string, unknown>,
  },
  suggestions: vi.fn(),
  onClear: { value: null as null | (() => void) },
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}))
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}))
vi.mock("nuqs", () => ({
  parseAsString: {},
  useQueryState: () => [mocks.destinationKey.value, mocks.setDestinationKey],
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: Options) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    onConfirm,
    description,
  }: {
    open: boolean
    onConfirm: () => void
    description: string
  }) =>
    open ? (
      <div>
        <p>{description}</p>
        <button data-testid="confirm" onClick={onConfirm} type="button">
          confirm
        </button>
      </div>
    ) : null,
}))
vi.mock("@/features/conversions/actions/rule", () => ({
  deleteConversionRuleAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionRules: () => mocks.rules.value,
  useDestinationRuleSuggestions: (key: string | null) => {
    mocks.suggestions(key)
    return { data: undefined }
  },
  useInvalidateRules: () => mocks.invalidate,
}))
vi.mock("@/features/conversions/hooks/use-sources", () => ({
  useRuleStats: () => ({ isError: false, data: { data: [] } }),
  useRuleTriggerLabels: () => ({ data: undefined }),
}))
vi.mock("@/features/conversions/components/auto-send-row", () => ({
  AutoSendRow: ({
    rule,
    onDelete,
    onEdit,
  }: {
    rule: { id: string }
    onDelete: () => void
    onEdit: () => void
  }) => (
    <li>
      <span>rule {rule.id}</span>
      <button onClick={onDelete} type="button">
        delete {rule.id}
      </button>
      <button onClick={onEdit} type="button">
        edit {rule.id}
      </button>
    </li>
  ),
}))
vi.mock("@/features/conversions/components/rule-dialog", () => ({
  RuleDialog: ({
    rule,
    presetDestinationKey,
  }: {
    rule?: { id: string }
    presetDestinationKey?: string
  }) => (
    <div>
      dialog {rule?.id ?? "new"} {presetDestinationKey ?? "no preset"}
    </div>
  ),
}))
vi.mock("@/features/conversions/components/rule-test-dialog", () => ({
  RuleTestDialog: () => null,
}))
vi.mock("@/features/conversions/components/rule-suggestions", () => ({
  RuleSuggestions: () => null,
}))
vi.mock("@/features/conversions/components/destination-select", () => ({
  DestinationSelect: ({
    clear,
  }: {
    clear: { label: string; onClear: () => void }
  }) => {
    mocks.onClear.value = clear.onClear
    return <div>filter</div>
  },
}))

const { AutoSendSection } = await import(
  "@/features/conversions/components/auto-send-section"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const access = makeConversionsAccess()
const ruleOn = (id: string, key: string | null) => ({
  id,
  trigger: { type: "orderStatus", statuses: ["orderPaid"] },
  destination: key ? { key, kind: "messengerPage", name: key } : null,
})
const loaded = (rules: unknown[]) => ({
  isError: false,
  isPending: false,
  isSuccess: true,
  data: { data: rules },
  refetch: vi.fn(),
})

describe("the Auto send section", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
    mocks.destinationKey.value = null
    mocks.rules.value = loaded([
      ruleOn("1", "meta:messenger:1"),
      ruleOn("2", "meta:messenger:2"),
    ])
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (overrides: Partial<typeof access> = {}) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <AutoSendSection />
        </ConversionsAccessProvider>,
      ),
    )
  const named = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(text),
    ) as HTMLButtonElement

  test("the header says each rule names who it sends for", () => {
    render()

    expect(container.textContent).toContain("conversions.autoSend.eligibility")
  })

  test("deleting a rule asks first and deletes nothing until the member confirms", () => {
    render()

    act(() => named("delete 1").click())
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(container.textContent).toContain(
      "conversions.autoSend.deleteWarning",
    )

    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="confirm"]')
        ?.click(),
    )
    expect(mocks.execute).toHaveBeenCalledWith({ id: "1" })
  })

  test("a deleted rule refreshes only the rule lists and closes the question", () => {
    render()
    act(() => named("delete 1").click())

    act(() => mocks.options?.onSuccess())

    expect(mocks.invalidate).toHaveBeenCalledTimes(1)
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "conversions.autoSend.deleted",
    )
    expect(container.querySelector('[data-testid="confirm"]')).toBeNull()
  })

  test("a failed delete says so and closes the question", () => {
    render()
    act(() => named("delete 1").click())

    act(() => mocks.options?.onError())

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.error.actionFailed",
    )
    expect(container.querySelector('[data-testid="confirm"]')).toBeNull()
  })

  test("a rule is listed only for the destination the page is narrowed to, named by the rule itself", () => {
    mocks.destinationKey.value = "meta:messenger:2"
    render()

    expect(container.textContent).toContain("rule 2")
    expect(container.textContent).not.toContain("rule 1")
    expect(mocks.suggestions).toHaveBeenCalledWith("meta:messenger:2")
  })

  test("the first rule of a narrowed page starts on that destination", () => {
    mocks.destinationKey.value = "meta:messenger:2"
    render()

    act(() => named("conversions.destinations.addRule").click())

    expect(container.textContent).toContain("dialog new meta:messenger:2")
  })

  test("a rule is edited on its own, and clearing the filter shows every rule again", () => {
    render()
    act(() => named("edit 2").click())
    expect(container.textContent).toContain("dialog 2 no preset")

    act(() => mocks.onClear.value?.())
    expect(mocks.setDestinationKey).toHaveBeenCalledWith(null)
  })

  test("a workspace with no rule gets the explanation and a way to add one", () => {
    mocks.rules.value = loaded([])
    render()

    expect(container.textContent).toContain("conversions.autoSend.empty.title")
  })

  test("a member without the permission, or on an expired trial, cannot add a rule", () => {
    render({ canSend: false })
    expect(named("conversions.destinations.addRule").disabled).toBe(true)

    render({ isExpired: true })
    expect(named("conversions.destinations.addRule").disabled).toBe(true)
  })

  test("a failed read shows a retry, not an empty list", () => {
    mocks.rules.value = {
      ...loaded([]),
      isError: true,
      isSuccess: false,
    }
    render()

    expect(container.textContent).not.toContain(
      "conversions.autoSend.empty.title",
    )
  })
})
