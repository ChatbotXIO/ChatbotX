// @vitest-environment jsdom

import { ORPCError } from "@orpc/client"
import { act } from "react"
import { toast } from "sonner"
import { describe, expect, test, vi } from "vitest"
import { state } from "./meta-business-agent-panel.mocks"
import {
  dialogHarness,
  IDS,
  invalidatedProcedures,
  mutationCallbacks,
  mutationSpy,
} from "./meta-business-agent-unit-a.helpers"

vi.mock("next-intl", async () =>
  (await import("./meta-business-agent-panel.mocks")).nextIntlMock(),
)
vi.mock("sonner", async () =>
  (await import("./meta-business-agent-panel.mocks")).sonnerMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/dialog", async () =>
  (await import("./meta-business-agent-panel.mocks")).dialogMock(),
)
vi.mock("@chatbotx.io/ui/components/ui/select", async () =>
  (await import("./meta-business-agent-unit-a.helpers")).selectMock(),
)
vi.mock("@tanstack/react-query", async () =>
  (await import("./meta-business-agent-panel.mocks")).reactQueryMock(),
)
vi.mock("@/lib/orpc/query", async () =>
  (await import("./meta-business-agent-panel.mocks")).orpcQueryMock(),
)

const { UsageLimitsDialog } = await import(
  "@/features/meta-business-agent/components/usage-limits-dialog"
)

const SAVED_ROW = {
  id: "b-1",
  unit: "aiReplies",
  scope: "perConversation",
  window: "1d",
  limit: 20,
  startDate: null,
  endDate: null,
}
const budgetData = (overrides: object = {}) => ({
  state: "available",
  appliesTo: "businessPortfolio",
  portfolioName: "Banana Agency",
  version: "v1",
  budgets: [SAVED_ROW],
  ...overrides,
})

describe("UsageLimitsDialog", () => {
  const h = dialogHarness()
  const onOpenChange = vi.fn()
  const renderDialog = (canManage = true) =>
    h.render(
      <UsageLimitsDialog
        canManage={canManage}
        inboxId={IDS.inboxId}
        onOpenChange={onOpenChange}
        open
        workspaceId={IDS.workspaceId}
      />,
    )
  const seed = (overrides: object = {}) => {
    state.queries["mba.getBudget"] = { data: budgetData(overrides) }
  }
  const save = () => h.button("metaBusinessAgent.usageLimits.save")
  const addLimit = () => h.click(h.button("metaBusinessAgent.usageLimits.add"))
  const alerts = () =>
    Array.from(h.container.querySelectorAll('[role="alert"]')).map(
      (alert) => alert.textContent,
    )

  test("shows only a skeleton while the limits load", () => {
    state.queries["mba.getBudget"] = { isPending: true }

    renderDialog()

    expect(h.container.querySelector('[data-slot="skeleton"]')).not.toBeNull()
    expect(h.text()).not.toContain("metaBusinessAgent.usageLimits.noLimit")
  })

  test("shows the translated message when the limits cannot be read", () => {
    state.queries["mba.getBudget"] = {
      isError: true,
      error: new ORPCError("metaBusinessAgentUnavailable"),
    }

    renderDialog()

    expect(alerts()).toEqual(["metaBusinessAgent.errors.unavailable"])
  })

  test("names the portfolio and says what reaching a limit does", () => {
    seed()

    renderDialog()

    expect(h.text()).toContain(
      'metaBusinessAgent.usageLimits.portfolioNote:{"name":"Banana Agency"}',
    )
    expect(h.text()).toContain("metaBusinessAgent.usageLimits.limitReached")
    expect(h.text()).toContain("metaBusinessAgent.optional")
  })

  test("uses the unnamed note when Meta gave no portfolio name", () => {
    seed({ portfolioName: null })

    renderDialog()

    expect(h.text()).toContain(
      "metaBusinessAgent.usageLimits.portfolioNoteUnnamed",
    )
  })

  test("an unknown portfolio shows the reason and no form", () => {
    state.queries["mba.getBudget"] = {
      data: { state: "unavailable", reason: "portfolioUnknown" },
    }

    renderDialog()

    expect(h.text()).toContain("metaBusinessAgent.usageLimits.portfolioUnknown")
    expect(h.container.querySelector("input")).toBeNull()
    expect(h.button("metaBusinessAgent.usageLimits.add")).toBeUndefined()
    expect(save()).toBeUndefined()
  })

  test("no limits says so and offers to add one", () => {
    seed({ budgets: [] })

    renderDialog()

    expect(h.text()).toContain("metaBusinessAgent.usageLimits.noLimit")
    expect(h.button("metaBusinessAgent.usageLimits.add")).toBeDefined()
    expect(save().disabled).toBe(true)
  })

  test("saves a new limit with the version it was read at and no dates", () => {
    seed({ budgets: [] })
    const update = mutationSpy("mba.updateBudget")
    renderDialog()

    addLimit()
    expect(save().disabled).toBe(true)
    h.type("#mba-limit-new-1-limit", "25")
    h.selectOption(1, "7d")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      expectedVersion: "v1",
      budgets: [{ unit: "aiReplies", window: "7d", limit: 25 }],
    })
  })

  test("keeps the id of a limit that is edited", () => {
    seed()
    const update = mutationSpy("mba.updateBudget")
    renderDialog()

    h.type("#mba-limit-b-1-limit", "30")
    h.selectOption(0, "tokens")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      expectedVersion: "v1",
      budgets: [{ id: "b-1", unit: "tokens", window: "1d", limit: 30 }],
    })
  })

  test("removing the last limit saves an empty list", () => {
    seed()
    const update = mutationSpy("mba.updateBudget")
    renderDialog()

    h.click(h.labelled('metaBusinessAgent.usageLimits.remove:{"number":1}'))
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      expectedVersion: "v1",
      budgets: [],
    })
  })

  test("a limit below 1 shows the message and blocks Save", () => {
    seed()
    renderDialog()

    h.type("#mba-limit-b-1-limit", "0")

    expect(alerts()).toEqual([
      "metaBusinessAgent.usageLimits.issues.limitInvalid",
    ])
    expect(save().disabled).toBe(true)
  })

  test("a campaign period sends both dates when they fit the window", () => {
    seed({ budgets: [{ ...SAVED_ROW, window: "7d" }] })
    const update = mutationSpy("mba.updateBudget")
    renderDialog()

    h.click(h.button("metaBusinessAgent.usageLimits.period"))
    h.type("#mba-limit-b-1-start", "2026-12-01")
    expect(alerts()).toEqual([
      "metaBusinessAgent.usageLimits.issues.periodIncomplete",
    ])
    h.type("#mba-limit-b-1-end", "2026-12-07")
    h.click(save())

    expect(update).toHaveBeenCalledWith({
      ...IDS,
      expectedVersion: "v1",
      budgets: [
        {
          id: "b-1",
          unit: "aiReplies",
          window: "7d",
          limit: 20,
          startDate: "2026-12-01",
          endDate: "2026-12-07",
        },
      ],
    })
  })

  test("a period longer than the window is blocked", () => {
    seed()
    renderDialog()

    h.click(h.button("metaBusinessAgent.usageLimits.period"))
    h.type("#mba-limit-b-1-start", "2026-12-01")
    h.type("#mba-limit-b-1-end", "2026-12-03")

    expect(alerts()).toEqual([
      "metaBusinessAgent.usageLimits.issues.periodTooLong",
    ])
    expect(save().disabled).toBe(true)
  })

  test("an end date before the start date is blocked", () => {
    seed({ budgets: [{ ...SAVED_ROW, window: "7d" }] })
    renderDialog()

    h.click(h.button("metaBusinessAgent.usageLimits.period"))
    h.type("#mba-limit-b-1-start", "2026-12-05")
    h.type("#mba-limit-b-1-end", "2026-12-01")

    expect(alerts()).toEqual([
      "metaBusinessAgent.usageLimits.issues.periodOrder",
    ])
  })

  test("a second limit with the same unit, window and period is blocked", () => {
    seed()
    renderDialog()

    addLimit()
    h.type("#mba-limit-new-1-limit", "5")

    expect(alerts()).toEqual(["metaBusinessAgent.usageLimits.issues.duplicate"])
    expect(save().disabled).toBe(true)
  })

  test("a saved list refreshes the limits, toasts and closes", async () => {
    seed()
    mutationSpy("mba.updateBudget")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateBudget").onSuccess({
        ...budgetData(),
        savedAsSent: true,
      })
    })

    expect(invalidatedProcedures()).toContain("getBudget")
    expect(toast.success).toHaveBeenCalledWith("messages.savedSuccessfully")
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test("limits that changed while saving stay open with a review warning", async () => {
    seed()
    mutationSpy("mba.updateBudget")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateBudget").onSuccess({
        ...budgetData(),
        savedAsSent: false,
      })
    })

    expect(alerts()).toEqual([
      "metaBusinessAgent.usageLimits.changedWhileSaving",
    ])
    expect(invalidatedProcedures()).toContain("getBudget")
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  test("a version conflict asks to reload and blocks Save until then", async () => {
    seed()
    mutationSpy("mba.updateBudget")
    renderDialog()
    h.type("#mba-limit-b-1-limit", "30")

    await act(async () => {
      await mutationCallbacks("mba.updateBudget").onError(
        new ORPCError("metaBusinessAgentBudgetChanged"),
      )
    })

    expect(h.text()).toContain("metaBusinessAgent.usageLimits.changedElsewhere")
    expect(save().disabled).toBe(true)
    expect(invalidatedProcedures()).not.toContain("getBudget")

    h.click(h.button("metaBusinessAgent.usageLimits.reload"))

    expect(invalidatedProcedures()).toContain("getBudget")
    expect(h.text()).not.toContain(
      "metaBusinessAgent.usageLimits.changedElsewhere",
    )
    expect(
      (h.container.querySelector("#mba-limit-b-1-limit") as HTMLInputElement)
        .value,
    ).toBe("20")
  })

  test("any other failure shows its message and refreshes the limits", async () => {
    seed()
    mutationSpy("mba.updateBudget")
    renderDialog()

    await act(async () => {
      await mutationCallbacks("mba.updateBudget").onError(
        new ORPCError("metaBusinessAgentBudgetInvalid"),
      )
    })

    expect(alerts()).toEqual(["metaBusinessAgent.errors.budgetInvalid"])
    expect(invalidatedProcedures()).toContain("getBudget")
  })

  test("disables the form while saving", () => {
    seed()
    state.pending["mba.updateBudget"] = true

    renderDialog()

    expect(
      (h.container.querySelector("#mba-limit-b-1-limit") as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(h.button("metaBusinessAgent.usageLimits.add").disabled).toBe(true)
  })

  test("shows a member the limits read-only with the admin-only note", () => {
    seed({
      budgets: [
        {
          ...SAVED_ROW,
          window: "7d",
          startDate: "2026-12-01",
          endDate: "2026-12-07",
        },
      ],
    })

    renderDialog(false)

    expect(h.text()).toContain("metaBusinessAgent.usageLimits.units.aiReplies")
    expect(h.text()).toContain("2026-12-01 – 2026-12-07")
    expect(h.text()).toContain("metaBusinessAgent.adminOnly")
    expect(h.container.querySelector("input")).toBeNull()
    expect(h.button("metaBusinessAgent.usageLimits.add")).toBeUndefined()
    expect(save()).toBeUndefined()
  })
})
