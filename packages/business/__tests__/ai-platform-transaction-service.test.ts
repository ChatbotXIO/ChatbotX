import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { aiPlatformTransactionService as transactions } from "../src/ai-platform/transaction-service"

const { charges, users } = vi.hoisted(() => ({
  charges: {
    listForTenant: vi.fn(),
    findForTenant: vi.fn(),
    summarizeForTenant: vi.fn(),
  },
  users: { findIdByEmail: vi.fn(), findById: vi.fn() },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiChargeRepository: charges,
  userRepository: users,
}))

const scope = { kind: "reseller", userId: "10", tenantId: "20" } as const
const query = {
  scope,
  from: "2026-12-01",
  to: "2026-12-30",
  workspaceId: "30",
  provider: "openai",
  model: "chat",
  feature: "reply",
  status: "settled",
  free: false,
} as const
const row = {
  tenantId: "20",
  keyOwnerId: "10",
  ownerId: "40",
  workspaceId: "30",
  callId: "call-1",
  createdAt: new Date("2026-12-20T12:00:00Z"),
  completedAt: new Date("2026-12-20T12:00:01Z"),
  status: "settled",
  creditsCharged: "8796093022208.001",
  costMicroUsd: "9007199254740993",
  providerOutcome: "completed",
  businessOutcome: "sendFailed",
  free: false,
}
const lookup = { scope, callId: row.callId }

describe("AI Platform transaction history", () => {
  beforeEach(() => vi.resetAllMocks())

  test("pagination and totals share tenant, key owner and all filters, including paid-only", async () => {
    const cursor = { createdAt: row.createdAt.toISOString(), callId: "call-0" }
    const nextCursor = { ...cursor, callId: row.callId }
    const filters = { ...query, ownerEmail: " Buyer@Example.Test " }
    const totals = {
      calls: 2,
      creditsCharged: "17592186044416.003",
      costMicroUsd: row.costMicroUsd,
      unknownCostCalls: 0,
    }
    users.findIdByEmail.mockResolvedValue({ id: row.ownerId })
    charges.listForTenant.mockResolvedValue({ rows: [row], nextCursor })
    charges.summarizeForTenant.mockResolvedValue(totals)
    const page = await transactions.listForScope({ ...filters, cursor })
    expect(page.nextCursor).toEqual(nextCursor)
    expect(page.rows[0]).toMatchObject({
      createdAt: cursor.createdAt,
      creditsCharged: row.creditsCharged,
    })
    expect(page.rows[0]).not.toHaveProperty("costMicroUsd")
    expect(await transactions.summarizeForScope(filters)).toEqual(totals)
    expect(users.findIdByEmail).toHaveBeenCalledWith({
      tenantId: scope.tenantId,
      email: "buyer@example.test",
    })
    const { scope: _scope, ...rest } = query
    const expected = {
      ...rest,
      tenantId: scope.tenantId,
      keyOwnerId: scope.userId,
      ownerId: row.ownerId,
    }
    expect(charges.listForTenant).toHaveBeenCalledExactlyOnceWith({
      ...expected,
      cursor,
      limit: 25,
    })
    expect(charges.summarizeForTenant).toHaveBeenCalledExactlyOnceWith(expected)
  })

  test("unknown owner email never widens the search to the entire tenant", async () => {
    const filters = { ...query, ownerEmail: "missing@example.test" }
    users.findIdByEmail
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "other" })
    expect(await transactions.listForScope(filters)).toEqual({
      rows: [],
      nextCursor: undefined,
    })
    expect(await transactions.summarizeForScope(filters)).toEqual({
      calls: 0,
      creditsCharged: "0.000",
      costMicroUsd: "0",
      unknownCostCalls: 0,
    })
    expect(charges.listForTenant).not.toHaveBeenCalled()
    expect(charges.summarizeForTenant).not.toHaveBeenCalled()
  })

  test("unfiltered platform history reads root charges without resolving an owner", async () => {
    const dates = { from: query.from, to: query.to }
    charges.listForTenant.mockResolvedValue({ rows: [] })
    await transactions.listForScope({ ...dates, scope: { kind: "platform" } })
    expect(users.findIdByEmail).not.toHaveBeenCalled()
    expect(charges.listForTenant).toHaveBeenCalledExactlyOnceWith({
      ...dates,
      tenantId: ROOT_TENANT_ID,
      keyOwnerId: null,
      ownerId: undefined,
      cursor: undefined,
      limit: 25,
    })
  })

  test("a missing platform email uses only the root directory", async () => {
    const ownerEmail = "missing@example.test"
    expect(
      await transactions.listForScope({
        ...query,
        scope: { kind: "platform" },
        ownerEmail,
      }),
    ).toEqual({ rows: [], nextCursor: undefined })
    expect(users.findIdByEmail).toHaveBeenCalledExactlyOnceWith({
      tenantId: ROOT_TENANT_ID,
      email: ownerEmail,
    })
    expect(charges.listForTenant).not.toHaveBeenCalled()
  })

  test("a reseller can filter their own usage by root email", async () => {
    const ownerEmail = "reseller@example.test"
    users.findIdByEmail
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: scope.userId })
    charges.listForTenant.mockResolvedValue({ rows: [] })
    await transactions.listForScope({ ...query, ownerEmail, free: true })
    expect(users.findIdByEmail).toHaveBeenLastCalledWith({
      tenantId: ROOT_TENANT_ID,
      id: scope.userId,
      email: ownerEmail,
    })
    expect(charges.listForTenant).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: scope.tenantId,
        ownerId: scope.userId,
        free: true,
      }),
    )
  })

  test.each([
    undefined,
    { ...row, tenantId: "other" },
    { ...row, keyOwnerId: "other" },
  ])("withholds missing and out-of-scope details before resolving the payer", async (result) => {
    charges.findForTenant.mockResolvedValue(result)
    expect(await transactions.findForScope(lookup)).toBeNull()
    expect(charges.findForTenant).toHaveBeenCalledExactlyOnceWith(
      scope.tenantId,
      row.callId,
    )
    expect(users.findById).not.toHaveBeenCalled()
  })

  test.each([
    [undefined, null],
    [{ id: row.ownerId, tenantId: "other", email: "other@example.test" }, null],
    [
      { id: row.ownerId, tenantId: ROOT_TENANT_ID, email: "root@example.test" },
      null,
    ],
    [
      {
        id: row.ownerId,
        tenantId: scope.tenantId,
        email: "buyer@example.test",
      },
      "buyer@example.test",
    ],
    [
      {
        id: scope.userId,
        tenantId: ROOT_TENANT_ID,
        email: "reseller@example.test",
      },
      "reseller@example.test",
    ],
  ] as const)("keeps snapshot IDs and only shows the current in-scope email", async (owner, ownerEmail) => {
    const ownerId = owner?.id ?? row.ownerId
    charges.findForTenant.mockResolvedValue({ ...row, ownerId })
    users.findById.mockResolvedValue(owner)
    expect(await transactions.findForScope(lookup)).toMatchObject({
      ownerId,
      ownerEmail,
      workspaceId: row.workspaceId,
      costMicroUsd: row.costMicroUsd,
      completedAt: row.completedAt.toISOString(),
      providerOutcome: "completed",
      businessOutcome: "sendFailed",
    })
  })

  test.each([
    ["pending", null, false],
    ["failed", "0.000", false],
    ["settled", "0.000", true],
    ["settled", "1.300", false],
  ])("distinguishes %s with debit %s and free=%s for the platform", async (status, creditsCharged, free) => {
    charges.findForTenant.mockResolvedValue({
      ...row,
      tenantId: ROOT_TENANT_ID,
      keyOwnerId: null,
      status,
      free,
      creditsCharged,
      completedAt: status === "pending" ? null : row.completedAt,
    })
    const detail = await transactions.findForScope({
      scope: { kind: "platform" },
      callId: row.callId,
    })
    expect(detail).toMatchObject({
      status,
      free,
      creditsCharged,
      completedAt: status === "pending" ? null : row.completedAt.toISOString(),
    })
  })
})
