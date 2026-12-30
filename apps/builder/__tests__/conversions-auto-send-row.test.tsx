// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { makeConversionsAccess } from "./helpers/conversions-access"

const mocks = vi.hoisted(() => ({
  options: null as {
    onSuccess: (args: {
      data?: { success: false; refusal: string } | { success: true }
    }) => Promise<void>
    onError: () => Promise<void>
  } | null,
  execute: vi.fn(),
  bind: vi.fn(),
  toastError: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  useFormatter: () => ({
    list: (items: string[]) => items.join(", "),
    number: String,
    relativeTime: () => "just now",
  }),
}))
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.toastError },
}))
vi.mock("next-safe-action/hooks", () => ({
  useAction: (_action: unknown, options: typeof mocks.options) => {
    mocks.options = options
    return { execute: mocks.execute, isPending: false }
  },
}))
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock("@chatbotx.io/ui/components/ui/switch", () => ({
  Switch: ({
    checked,
    disabled,
    onCheckedChange,
  }: {
    checked: boolean
    disabled?: boolean
    onCheckedChange: (checked: boolean) => void
  }) => (
    <button
      aria-checked={checked}
      data-disabled={disabled ? "" : undefined}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      role="switch"
      type="button"
    />
  ),
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/rule", () => ({
  updateConversionRuleAction: { bind: mocks.bind },
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateRules: () => mocks.invalidate,
}))
const { AutoSendRow } = await import(
  "@/features/conversions/components/auto-send-row"
)
const { ConversionsAccessProvider } = await import(
  "@/features/conversions/components/conversions-access-provider"
)

const updatedAt = new Date("2026-12-01T00:00:00Z")
const rule = {
  id: "7",
  enabled: true,
  eventType: "purchase",
  trigger: { type: "orderStatus", statuses: ["orderPaid"] },
  valueSource: "orderTotal",
  value: null,
  currency: "USD",
  frequency: "oncePerDay",
  destination: {
    key: "meta:messenger:1",
    kind: "messengerPage",
    name: "Shop A",
  },
  updatedAt,
} as unknown as Parameters<typeof AutoSendRow>[0]["rule"]

const access = makeConversionsAccess()

describe("Auto send row", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
    mocks.bind.mockReturnValue("bound")
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (
    overrides: Partial<typeof access> = {},
    lastEditor: Parameters<typeof AutoSendRow>[0]["stat"] extends infer S
      ? S extends { lastEditor: infer E }
        ? E
        : never
      : never = { kind: "api" },
    sent: { count: number; at: Date | null } = { count: 12, at: updatedAt },
    audience: "adAttributed" | "everyone" = "adAttributed",
  ) =>
    act(() =>
      root.render(
        <ConversionsAccessProvider access={{ ...access, ...overrides }}>
          <ul>
            <AutoSendRow
              layout="cards"
              names={undefined}
              onDelete={vi.fn()}
              onEdit={vi.fn()}
              onTest={vi.fn()}
              rule={{ ...rule, audience }}
              showDestination
              stat={{
                ruleId: "7",
                sent: sent.count,
                skipped: 3,
                failed: 0,
                mainSkipReason: "noClickId",
                lastSentAt: sent.at,
                lastEditor,
              }}
            />
          </ul>
        </ConversionsAccessProvider>,
      ),
    )
  const toggle = () =>
    container.querySelector<HTMLElement>('[role="switch"]') as HTMLElement

  test("turning a rule off asks the server with the version the member saw", () => {
    render()
    act(() => toggle().click())
    expect(mocks.execute).toHaveBeenCalledWith({
      id: "7",
      enabled: false,
      expectedUpdatedAt: updatedAt,
    })
    expect(toggle().getAttribute("aria-checked")).toBe("false")
  })

  test("the switch goes back and the member is told in words when the server refuses", async () => {
    render()
    act(() => toggle().click())
    await act(async () => {
      await mocks.options?.onSuccess({
        data: { success: false, refusal: "ruleVersionConflict" },
      })
    })
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.rule.errors.conflict",
    )
  })

  test("the switch stays locked until the list was read again, so a second click cannot carry a stale version", () => {
    render()
    act(() => toggle().click())
    expect(toggle().hasAttribute("data-disabled")).toBe(true)
  })

  test("any other failure says to try again and goes back", async () => {
    render()
    act(() => toggle().click())
    await act(async () => {
      await mocks.options?.onError()
    })
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(mocks.toastError).toHaveBeenCalledWith(
      "conversions.error.actionFailed",
    )
  })

  test("the destination is named by the rule itself", () => {
    render()
    expect(container.textContent).toContain("conversions.kind.messenger")
    expect(container.textContent).toContain("Shop A")
  })

  test.each([
    [{ kind: "member", name: "Lan" } as const, "editedBy"],
    [{ kind: "api" } as const, "editedByApi"],
    [null, "editedByUnknown"],
  ])("who last saved the rule reads %j as %s, never `API` for an unknown one", (editor, key) => {
    render({}, editor)
    expect(container.textContent).toContain(`conversions.autoSend.${key}`)
    if (key !== "editedByApi") {
      expect(container.textContent).not.toContain("editedByApi")
    }
  })

  test("the main reason skipped events were skipped is shown", () => {
    render()
    expect(container.textContent).toContain(
      "conversions.autoSend.skippedWithReason",
    )
    expect(container.textContent).toContain(
      "conversions.events.failure.noClickId",
    )
  })

  test("a rule that sent nothing says so once, not as a zero count next to it", () => {
    render({}, { kind: "api" }, { count: 0, at: null })

    expect(container.textContent).toContain("conversions.autoSend.neverSent")
    expect(container.textContent).not.toContain("conversions.autoSend.sent")
    expect(container.textContent).not.toContain("conversions.autoSend.lastSent")
  })

  test("a rule that sent reads the count and when it last sent, on one line", () => {
    render()

    expect(container.textContent).toContain(
      'conversions.autoSend.sent:{"count":12} \u00b7 conversions.autoSend.lastSent',
    )
    expect(container.textContent).not.toContain(
      "conversions.autoSend.neverSent",
    )
  })

  test.each([
    ["everyone", true],
    ["adAttributed", false],
  ] as const)("a rule for the %s audience names it on the row: %s", (audience, named) => {
    render({}, { kind: "api" }, { count: 0, at: null }, audience)

    expect(
      container.textContent?.includes("conversions.autoSend.everyCustomer"),
    ).toBe(named)
  })

  test("an expired trial cannot switch a rule", () => {
    render({ isExpired: true })
    expect(toggle().hasAttribute("data-disabled")).toBe(true)
  })
})
