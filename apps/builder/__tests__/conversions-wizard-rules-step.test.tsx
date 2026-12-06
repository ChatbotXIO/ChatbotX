// @vitest-environment jsdom

import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  actionOptions: null as {
    onError: (args: { error: { serverError: string } }) => void
  } | null,
  executeAsync: vi.fn(),
  bind: vi.fn(),
  onChanged: vi.fn(),
  ruleDialogProps: null as {
    onClose: () => void
    presetDestinationKey?: string
  } | null,
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  rules: {
    value: {
      isPending: false,
      isError: false,
      data: { data: [] as unknown[] },
      refetch: vi.fn(),
    },
  },
  suggestions: {
    value: {
      isPending: false,
      isError: false,
      data: { data: [] as unknown[] },
      refetch: vi.fn(),
    },
  },
}))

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
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: { onError: () => void }) => {
    mocks.actionOptions = options
    return { executeAsync: mocks.executeAsync, isPending: false }
  },
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/rule", () => ({
  batchCreateConversionRulesAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useConversionRules: () => mocks.rules.value,
  useDestinationRuleSuggestions: () => mocks.suggestions.value,
}))
// The shared rule rows (switch, edit, test, delete) are tested with Sources › Auto send.
vi.mock("@/features/conversions/components/auto-send-rule-list", () => ({
  AutoSendRuleList: ({ rules }: { rules: { id: string }[] }) => (
    <ul data-testid="own-rules">
      {rules.map((rule) => (
        <li key={rule.id}>{rule.id}</li>
      ))}
    </ul>
  ),
}))
vi.mock("@/features/conversions/components/rule-dialog", () => ({
  RuleDialog: (props: {
    onClose: () => void
    presetDestinationKey?: string
  }) => {
    mocks.ruleDialogProps = props
    return <div data-testid="rule-dialog" />
  },
}))
const { RulesStep } = await import(
  "@/features/conversions/components/wizard-rules-step"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const destination = {
  destinationKey: "meta:messenger:1",
  channel: "messenger",
  integrationId: "int-1",
  name: "Shop A",
} as Parameters<typeof RulesStep>[0]["destination"]

const orderRule = {
  eventType: "purchase",
  trigger: { type: "orderStatus", statuses: ["orderPaid"] },
  valueSource: "orderTotal",
  value: null,
  currency: null,
  frequency: "oncePerDay",
  usedByCount: 6,
  origin: "workspace",
}
const replyRule = {
  eventType: "lead",
  trigger: { type: "contactReplied", firstReplyOnly: true },
  valueSource: "none",
  value: null,
  currency: null,
  frequency: "oncePerDay",
  usedByCount: 2,
  origin: "workspace",
}

const fullAccess = makeConversionsAccess({ isSuperAdmin: true })

describe("wizard step 2: rules", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
    mocks.executeAsync.mockResolvedValue({
      data: { results: [{ status: "created" }] },
    })
    mocks.rules.value.data = { data: [] }
    mocks.suggestions.value.data = { data: [orderRule, replyRule] }
    mocks.ruleDialogProps = null
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (access = fullAccess, node?: ReactNode) => {
    act(() => {
      root.render(
        <ConversionsAccessProvider access={access}>
          {node ?? (
            <RulesStep destination={destination} onChanged={mocks.onChanged} />
          )}
        </ConversionsAccessProvider>,
      )
    })
  }
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((candidate) =>
      candidate.textContent?.includes(label),
    ) as HTMLButtonElement

  test("shows the rules other destinations use and applies nothing until a click", () => {
    render()
    expect(container.textContent).toContain("conversions.wizard.rules.others")
    expect(container.textContent).toContain(
      'conversions.wizard.rules.usedBy:{"count":6}',
    )
    expect(mocks.executeAsync).not.toHaveBeenCalled()
  })

  test("shows Add rule even without suggestions and opens the existing dialog for this destination", () => {
    mocks.suggestions.value.data = { data: [] }
    render()

    expect(button("conversions.destinations.addRule")).toBeDefined()
    act(() => {
      button("conversions.destinations.addRule").click()
    })

    expect(
      container.querySelector('[data-testid="rule-dialog"]'),
    ).not.toBeNull()
    expect(mocks.ruleDialogProps?.presetDestinationKey).toBe("meta:messenger:1")
  })

  test("Apply creates one rule on this destination only; an order rule carries no frequency", async () => {
    render()
    const applyButtons = Array.from(
      container.querySelectorAll("button"),
    ).filter(
      (candidate) => candidate.textContent === "conversions.wizard.rules.apply",
    )
    await act(async () => {
      applyButtons[0]?.click()
      await Promise.resolve()
    })

    expect(mocks.executeAsync).toHaveBeenCalledOnce()
    const call = mocks.executeAsync.mock.calls[0]?.[0] as {
      rule: Record<string, unknown>
      destinationKeys: string[]
    }
    expect(call.destinationKeys).toEqual(["meta:messenger:1"])
    expect(call.rule.eventType).toBe("purchase")
    expect(call.rule).not.toHaveProperty("frequency")
    expect(mocks.onChanged).toHaveBeenCalledOnce()
  })

  test("a reply rule keeps its frequency when applied", async () => {
    render()
    const applyButtons = Array.from(
      container.querySelectorAll("button"),
    ).filter(
      (candidate) => candidate.textContent === "conversions.wizard.rules.apply",
    )
    await act(async () => {
      applyButtons[1]?.click()
      await Promise.resolve()
    })
    const call = mocks.executeAsync.mock.calls[0]?.[0] as {
      rule: { frequency?: string }
    }
    expect(call.rule.frequency).toBe("oncePerDay")
  })

  test("Apply all applies every suggestion, one request each", async () => {
    render()
    await act(async () => {
      button("conversions.wizard.rules.applyAll").click()
      await Promise.resolve()
    })
    expect(mocks.executeAsync).toHaveBeenCalledTimes(2)
  })

  test("a rejected rule shows its specific translated reason instead of claiming success", async () => {
    mocks.executeAsync.mockResolvedValue({
      data: {
        results: [
          {
            status: "rejected",
            destinationKey: "meta:messenger:1",
            error: { code: "currencyNotAllowed" },
          },
        ],
      },
    })
    render()
    await act(async () => {
      button("conversions.wizard.rules.applyAll").click()
      await Promise.resolve()
    })
    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.rule.apply.rejected.currencyNotAllowed",
    )
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  test("a failed request shows the translated generic message, never the server's English", () => {
    render()

    mocks.actionOptions?.onError({
      error: { serverError: "Permission denied for workspace 5" },
    })

    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.error.actionFailed",
    )
  })

  test("without the conversions permission the buttons are disabled and the reason is shown", () => {
    render({ ...fullAccess, canSend: false, isSuperAdmin: false })
    expect(button("conversions.wizard.rules.applyAll").disabled).toBe(true)
    expect(button("conversions.destinations.addRule").disabled).toBe(true)
    expect(container.textContent).toContain("conversions.disabled.noPermission")
  })

  test("starter suggestions are labeled as suggestions, not as used by other destinations", () => {
    mocks.suggestions.value.data = {
      data: [{ ...orderRule, origin: "starter", usedByCount: 0 }],
    }
    render()
    expect(container.textContent).toContain("conversions.wizard.rules.starter")
    expect(container.textContent).not.toContain(
      "conversions.wizard.rules.usedBy",
    )
  })

  test("the destination's own rules are listed with their actions (matched by its integration), others are not", () => {
    mocks.rules.value.data = {
      data: [
        {
          id: "r1",
          enabled: true,
          integrationMessengerId: "int-1",
          eventType: "lead",
          trigger: { type: "contactReplied", firstReplyOnly: true },
          valueSource: "none",
        },
        {
          id: "r2",
          enabled: true,
          integrationMessengerId: "other",
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderPaid"] },
          valueSource: "none",
        },
      ],
    }
    mocks.suggestions.value.data = { data: [] }
    render()
    const own = container.querySelector('[data-testid="own-rules"]')
    expect(
      Array.from(own?.querySelectorAll("li") ?? [], (li) => li.textContent),
    ).toEqual(["r1"])
  })
})
