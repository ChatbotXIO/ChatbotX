import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaFailure,
  TARGET,
  unknownOutcome,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: vi.fn(),
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)
const { validateBudgets } = await import("../src/meta-business-agent/budget")

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }

const VERSION_FORMAT = /^[0-9a-f]{16}$/
const PORTFOLIO = {
  entityId: "100000000000001",
  accessToken: TARGET.accessToken,
}
const turns = (overrides = {}) => ({
  budget_id: "b-1",
  unit_type: "ai_turn" as const,
  time_window: "one_day" as const,
  max_budget: 500,
  ...overrides,
})

const integration = (businessId: string) => ({
  id: TARGET.integrationId,
  phoneNumberId: TARGET.entityId,
  wabaId: TARGET.accountId,
  businessId,
  auth: { tokens: { accessToken: TARGET.accessToken } },
})

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue(integration(""))
  gateway.findBudgetOwner.mockResolvedValue({
    portfolioId: "100000000000001",
    portfolioName: "Banana Agency",
  })
})

describe("portfolio resolution", () => {
  test("an empty business id is looked up from the WABA and cached 24 h under the number's tag, never with the token", async () => {
    gateway.getBudgets.mockResolvedValue({ budgets: [] })

    await metaBusinessAgentService.getBudget(request)
    await metaBusinessAgentService.getBudget(request)

    expect(gateway.findBudgetOwner).toHaveBeenCalledTimes(1)
    expect(gateway.findBudgetOwner).toHaveBeenCalledWith({
      accessToken: TARGET.accessToken,
      accountId: TARGET.accountId,
    })
    const entry = redis.cache.get(`meta-business-agent:portfolio:${INBOX_ID}`)
    expect(entry).toMatchObject({
      ttl: 86_400,
      tags: [`meta-business-agent:${INBOX_ID}`],
      value: { portfolioId: "100000000000001", portfolioName: "Banana Agency" },
    })
    expect(JSON.stringify(entry)).not.toContain(TARGET.accessToken)
  })

  test("a business id on the channel row is used without asking Meta", async () => {
    mocks.findIntegration.mockResolvedValue(integration("100000000000001"))
    gateway.getBudgets.mockResolvedValue({ budgets: [] })

    const state = await metaBusinessAgentService.getBudget(request)

    expect(gateway.findBudgetOwner).not.toHaveBeenCalled()
    expect(gateway.getBudgets).toHaveBeenCalledWith(PORTFOLIO)
    expect(state).toMatchObject({ state: "available", portfolioName: null })
  })

  test("a number whose portfolio Meta does not name is unavailable, with no budget call, and is looked up again next time", async () => {
    gateway.findBudgetOwner.mockResolvedValue(null)

    await expect(metaBusinessAgentService.getBudget(request)).resolves.toEqual({
      state: "unavailable",
      reason: "portfolioUnknown",
    })
    await metaBusinessAgentService.getBudget(request)

    expect(gateway.getBudgets).not.toHaveBeenCalled()
    expect(gateway.findBudgetOwner).toHaveBeenCalledTimes(2)
  })

  test("a failing lookup is an error that is not cached", async () => {
    gateway.findBudgetOwner.mockRejectedValueOnce(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.getBudget(request),
    ).rejects.toMatchObject({
      code: "metaBusinessAgentNoAccess",
    })
    expect(redis.cache.size).toBe(0)
  })

  test("a failure that is not a Meta failure (a channel exception) is logged and becomes the unavailable error", async () => {
    class WhatsappException extends Error {
      constructor() {
        super("(#100) token for act_1234 is invalid")
        this.name = "WhatsappException"
      }
    }
    gateway.findBudgetOwner.mockRejectedValue(new WhatsappException())

    const error = await metaBusinessAgentService
      .getBudget(request)
      .catch((caught) => caught)

    expect(error).toMatchObject({ code: "metaBusinessAgentUnavailable" })
    expect(error.name).toBe("ChatbotXException")
    expect(error.message).not.toContain("act_1234")
    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion: "x",
        budgets: [],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnavailable" })
    expect(redis.cache.size).toBe(0)
  })

  test("a write drops the cached portfolio with the number's tag", async () => {
    gateway.getBudgets.mockResolvedValue({ budgets: [] })
    await metaBusinessAgentService.getBudget(request)

    const { invalidateOverview } = await import(
      "../src/meta-business-agent/runtime"
    )
    await invalidateOverview(INBOX_ID)

    expect(redis.cache.has(`meta-business-agent:portfolio:${INBOX_ID}`)).toBe(
      false,
    )
  })
})

describe("getBudget", () => {
  test("maps units, scopes and windows, and the version is a hash of the canonical set", async () => {
    gateway.getBudgets.mockResolvedValue({
      budgets: [
        turns(),
        {
          budget_id: "b-2",
          unit_type: "token",
          time_window: "thirty_days",
          max_budget: 9,
          start_date: "2026-12-02",
          end_date: "2026-12-10",
        },
      ],
    })

    const state = await metaBusinessAgentService.getBudget(request)

    expect(state).toMatchObject({
      state: "available",
      appliesTo: "businessPortfolio",
      portfolioName: "Banana Agency",
      budgets: [
        {
          id: "b-1",
          unit: "aiReplies",
          scope: "perConversation",
          window: "1d",
          limit: 500,
          startDate: null,
          endDate: null,
        },
        {
          id: "b-2",
          unit: "tokens",
          scope: "businessPortfolio",
          window: "30d",
          limit: 9,
          startDate: "2026-12-02",
          endDate: "2026-12-10",
        },
      ],
    })
    if (state.state !== "available") {
      throw new Error("unavailable")
    }
    expect(state.version).toMatch(VERSION_FORMAT)
    gateway.getBudgets.mockResolvedValue({
      budgets: [turns({ max_budget: 501 })],
    })
    const changed = await metaBusinessAgentService.getBudget(request)
    expect(changed.state === "available" && changed.version).not.toBe(
      state.version,
    )
  })

  test("the version does not depend on Meta's row order", async () => {
    const rows = [
      turns(),
      turns({ budget_id: "b-2", time_window: "seven_days" }),
    ]
    gateway.getBudgets.mockResolvedValueOnce({ budgets: rows })
    gateway.getBudgets.mockResolvedValueOnce({ budgets: [...rows].reverse() })

    const first = await metaBusinessAgentService.getBudget(request)
    const second = await metaBusinessAgentService.getBudget(request)

    expect(first).toMatchObject({ version: expect.any(String) })
    expect(second).toMatchObject({
      version: (first as { version: string }).version,
    })
  })
})

describe("validateBudgets", () => {
  const row = (overrides = {}) => ({
    unit: "aiReplies" as const,
    window: "1d" as const,
    limit: 10,
    ...overrides,
  })

  test("a valid set has no problem; dates alone are optional and an end date alone is allowed", () => {
    expect(
      validateBudgets([
        row(),
        row({ window: "7d", endDate: "2026-12-31" }),
        row({
          unit: "tokens",
          window: "7d",
          startDate: "2026-12-02",
          endDate: "2026-12-08",
        }),
      ]),
    ).toEqual([])
  })

  test.each([
    ["a limit of 0", row({ limit: 0 }), "whole number"],
    ["a fractional limit", row({ limit: 1.5 }), "whole number"],
    [
      "a start date without an end date",
      row({ startDate: "2026-12-02" }),
      "needs an end date",
    ],
    [
      "an end before the start",
      row({ startDate: "2026-12-10", endDate: "2026-12-02" }),
      "before the start",
    ],
    [
      "a period longer than the window (9 days in a 1-day window)",
      row({ startDate: "2026-12-02", endDate: "2026-12-10" }),
      "longer than its 1d window",
    ],
    [
      "a date that is not a date",
      row({ startDate: "2026-02-31", endDate: "2026-03-01" }),
      "dates look like",
    ],
    ["a malformed date", row({ endDate: "12/31" }), "dates look like"],
  ])("%s", (_name, input, expected) => {
    expect(validateBudgets([input]).join(" ")).toContain(expected)
  })

  test("the period is counted inclusively: 7 days fit a 7-day window, 8 do not", () => {
    expect(
      validateBudgets([
        row({ window: "7d", startDate: "2026-12-02", endDate: "2026-12-08" }),
      ]),
    ).toEqual([])
    expect(
      validateBudgets([
        row({ window: "7d", startDate: "2026-12-02", endDate: "2026-12-09" }),
      ]),
    ).not.toEqual([])
  })

  test("a duplicate is the same unit, window and period; another period or window is not", () => {
    expect(validateBudgets([row(), row()]).join(" ")).toContain(
      "already has the same",
    )
    expect(validateBudgets([row(), row({ window: "7d" })])).toEqual([])
    expect(validateBudgets([row({ endDate: "2026-12-31" }), row()])).toEqual([])
  })
})

describe("updateBudget", () => {
  const current = () => ({ budgets: [turns()] })

  const versionOfCurrent = async () => {
    gateway.getBudgets.mockResolvedValueOnce(current())
    const state = await metaBusinessAgentService.getBudget(request)
    if (state.state !== "available") {
      throw new Error("unavailable")
    }
    return state.version
  }

  test("re-reads, checks the version, POSTs the whole set in Meta's shape without nulls, then reads it back", async () => {
    const expectedVersion = await versionOfCurrent()
    const saved = {
      budgets: [
        turns({ max_budget: 800 }),
        {
          budget_id: "b-9",
          unit_type: "token" as const,
          time_window: "seven_days" as const,
          max_budget: 5000,
        },
      ],
    }
    gateway.getBudgets
      .mockResolvedValueOnce(current())
      .mockResolvedValueOnce(saved)
    gateway.setBudgets.mockResolvedValue(saved)

    const result = await metaBusinessAgentService.updateBudget(request, {
      expectedVersion,
      budgets: [
        {
          id: "b-1",
          unit: "aiReplies",
          window: "1d",
          limit: 800,
          startDate: null,
          endDate: null,
        },
        { unit: "tokens", window: "7d", limit: 5000 },
      ],
    })

    expect(gateway.setBudgets).toHaveBeenCalledWith(PORTFOLIO, [
      {
        budget_id: "b-1",
        unit_type: "ai_turn",
        time_window: "one_day",
        max_budget: 800,
      },
      { unit_type: "token", time_window: "seven_days", max_budget: 5000 },
    ])
    expect(result).toMatchObject({
      savedAsSent: true,
      budgets: [{ id: "b-1", limit: 800 }, { id: "b-9" }],
    })
    expect(redis.lockedKeys).toContain(
      "meta-business-agent:budget:100000000000001",
    )
  })

  test("a different version is budgetChanged and nothing is written", async () => {
    gateway.getBudgets.mockResolvedValue(current())

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion: "stale",
        budgets: [{ id: "b-1", unit: "aiReplies", window: "1d", limit: 5 }],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBudgetChanged" })

    expect(gateway.setBudgets).not.toHaveBeenCalled()
  })

  test("a row that names an id the set no longer has is budgetChanged", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets.mockResolvedValue(current())

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion,
        budgets: [{ id: "b-gone", unit: "aiReplies", window: "1d", limit: 5 }],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBudgetChanged" })
  })

  test("invalid rows are refused before any Meta call", async () => {
    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion: "x",
        budgets: [{ unit: "aiReplies", window: "1d", limit: 0 }],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBudgetInvalid" })

    expect(gateway.getBudgets).not.toHaveBeenCalled()
    expect(gateway.findBudgetOwner).not.toHaveBeenCalled()
  })

  test("an empty set clears every limit", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets
      .mockResolvedValueOnce(current())
      .mockResolvedValueOnce({ budgets: [] })
    gateway.setBudgets.mockResolvedValue({ budgets: [] })

    const result = await metaBusinessAgentService.updateBudget(request, {
      expectedVersion,
      budgets: [],
    })

    expect(gateway.setBudgets).toHaveBeenCalledWith(PORTFOLIO, [])
    expect(result).toMatchObject({ budgets: [], savedAsSent: true })
  })

  test("a set that differs when read back (edited elsewhere meanwhile) is reported as not saved as sent", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets
      .mockResolvedValueOnce(current())
      .mockResolvedValueOnce({ budgets: [turns({ max_budget: 1 })] })
    gateway.setBudgets.mockResolvedValue({ budgets: [] })

    const result = await metaBusinessAgentService.updateBudget(request, {
      expectedVersion,
      budgets: [{ id: "b-1", unit: "aiReplies", window: "1d", limit: 800 }],
    })

    expect(result).toMatchObject({
      savedAsSent: false,
      budgets: [{ limit: 1 }],
    })
  })

  test("an unknown outcome is settled by reading the set back before anything else is written", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets
      .mockResolvedValueOnce(current())
      .mockResolvedValueOnce({ budgets: [turns({ max_budget: 800 })] })
    gateway.setBudgets.mockRejectedValue(unknownOutcome())

    const result = await metaBusinessAgentService.updateBudget(request, {
      expectedVersion,
      budgets: [{ id: "b-1", unit: "aiReplies", window: "1d", limit: 800 }],
    })

    expect(gateway.setBudgets).toHaveBeenCalledTimes(1)
    expect(result.savedAsSent).toBe(true)
  })

  test("an unknown outcome whose read-back fails is unknown", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets
      .mockResolvedValueOnce(current())
      .mockRejectedValueOnce(unknownOutcome())
    gateway.setBudgets.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion,
        budgets: [{ id: "b-1", unit: "aiReplies", window: "1d", limit: 800 }],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("Meta's rejection (a duplicate it saw) leaves as its content rejection", async () => {
    const expectedVersion = await versionOfCurrent()
    gateway.getBudgets.mockResolvedValueOnce(current())
    gateway.setBudgets.mockRejectedValue(
      metaFailure("invalidRequest", { detail: "Duplicate budget" }),
    )

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion,
        budgets: [{ id: "b-1", unit: "aiReplies", window: "1d", limit: 800 }],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })

  test("a number whose portfolio cannot be found cannot be written", async () => {
    gateway.findBudgetOwner.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion: "x",
        budgets: [],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBudgetInvalid" })
  })

  test("a busy lock is a busy error", async () => {
    redis.lockBusy.add("meta-business-agent:budget:100000000000001")

    await expect(
      metaBusinessAgentService.updateBudget(request, {
        expectedVersion: "x",
        budgets: [],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentBusy" })
  })
})
