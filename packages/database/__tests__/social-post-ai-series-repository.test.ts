// @vitest-environment node

import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"

const LEASE_AS_INSTANT = /"aiPrepareLeaseExpiresAt" = \$\d+::timestamptz/

const mocks = vi.hoisted(() => {
  const rows: { current: unknown[] } = { current: [] }
  const chain: Record<string, ReturnType<typeof vi.fn>> & {
    then: (resolve: (value: unknown[]) => unknown) => Promise<unknown>
  } = {
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable query chain
    then: (resolve) => Promise.resolve(rows.current).then(resolve),
  } as never
  for (const method of [
    "select",
    "from",
    "where",
    "orderBy",
    "limit",
    "update",
    "set",
    "returning",
  ]) {
    chain[method] = vi.fn(() => chain)
  }
  return { chain, rows }
})

const execute = vi.fn()
const tx = {
  execute,
  select: mocks.chain.select,
  update: mocks.chain.update,
} as never

vi.mock("../src/client", async () => ({
  ...(await import("drizzle-orm")),
  db: tx,
}))

const { socialPostAiSeriesRepository } = await import(
  "../src/repositories/social-post/ai-series"
)
const { approvalAllowsPublishing } = await import("../src/partials/social-post")
const { socialPostPublishRepository } = await import(
  "../src/repositories/social-post/publishing"
)
const { socialPostRecurrenceRepository } = await import(
  "../src/repositories/social-post/recurrence"
)

const dialect = new PgDialect()
const render = (condition: unknown) => dialect.sqlToQuery(condition as SQL)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rows.current = []
})

describe("socialPostAiSeriesRepository.claimDue", () => {
  test("a claim bumps the fence and sets the lease, and counts no attempt (the job counts it when it starts)", async () => {
    await socialPostAiSeriesRepository.claimDue(
      { leaseMs: 600_000, limit: 7 },
      tx,
    )

    const set = mocks.chain.set.mock.calls[0]?.[0]
    expect(Object.keys(set).sort()).toEqual([
      "aiPrepareFence",
      "aiPrepareLeaseExpiresAt",
    ])
  })
})

describe("socialPostAiSeriesRepository.releaseClaim", () => {
  test("clears the lease only where it is the claim's own, and keeps the attempts", async () => {
    mocks.rows.current = [{ id: "s1" }]

    const released = await socialPostAiSeriesRepository.releaseClaim(
      {
        id: "s1",
        leaseToken: "2026-12-05 10:10:00.123456+00",
        workspaceId: "w1",
      },
      tx,
    )

    expect(released).toBe(true)
    const set = mocks.chain.set.mock.calls[0]?.[0]
    expect(Object.keys(set)).toEqual(["aiPrepareLeaseExpiresAt"])
    expect(set.aiPrepareLeaseExpiresAt).toBeNull()
    const { params, sql } = render(mocks.chain.where.mock.calls[0]?.[0])
    // Compared as an instant, not as session-formatted text.
    expect(sql).toMatch(LEASE_AS_INSTANT)
    expect(params).toContain("2026-12-05 10:10:00.123456+00")
    expect(params).toContain("ai")
  })
})

describe("socialPostAiSeriesRepository.releaseClaim options", () => {
  const claim = {
    id: "s1",
    leaseToken: "2026-12-05 10:10:00.123456+00",
    workspaceId: "w1",
  }

  test("a refund gives the counted attempt back, never below zero", async () => {
    mocks.rows.current = [{ id: "s1" }]

    await socialPostAiSeriesRepository.releaseClaim(
      { ...claim, refundAttempt: true },
      tx,
    )

    const set = mocks.chain.set.mock.calls[0]?.[0]
    expect(render(set.aiPrepareAttempts).sql).toContain("GREATEST(")
    expect(set.aiPrepareLeaseExpiresAt).toBeNull()
  })

  test("a hold keeps the lease for a while and touches no attempt", async () => {
    mocks.rows.current = [{ id: "s1" }]

    await socialPostAiSeriesRepository.releaseClaim(
      { ...claim, holdMs: 300_000 },
      tx,
    )

    const set = mocks.chain.set.mock.calls[0]?.[0]
    expect(set).not.toHaveProperty("aiPrepareAttempts")
    expect(render(set.aiPrepareLeaseExpiresAt).sql).toContain("now() +")
  })
})

describe("socialPostAiSeriesRepository.renewClaim", () => {
  const claim = {
    countAttempt: true,
    fence: 4,
    id: "s1",
    leaseMs: 600_000,
    leaseToken: "2026-12-05 10:10:00.123456+00",
    workspaceId: "w1",
  }

  test("is one UPDATE conditional on the fence and the claim's own lease; it counts the attempt only when asked", async () => {
    mocks.rows.current = [{ attempt: 1, leaseToken: "next" }]

    const renewed = await socialPostAiSeriesRepository.renewClaim(claim, tx)

    expect(renewed).toEqual({ attempt: 1, leaseToken: "next" })
    const set = mocks.chain.set.mock.calls[0]?.[0]
    expect(render(set.aiPrepareAttempts).sql).toContain("+ 1")
    const { params, sql } = render(mocks.chain.where.mock.calls[0]?.[0])
    expect(sql).toMatch(LEASE_AS_INSTANT)
    expect(params).toContain(4)
    expect(params).toContain("2026-12-05 10:10:00.123456+00")

    mocks.chain.set.mockClear()
    await socialPostAiSeriesRepository.renewClaim(
      { ...claim, countAttempt: false },
      tx,
    )
    expect(mocks.chain.set.mock.calls[0]?.[0]).not.toHaveProperty(
      "aiPrepareAttempts",
    )
  })

  test("is null when the claim was superseded", async () => {
    mocks.rows.current = []

    expect(await socialPostAiSeriesRepository.renewClaim(claim, tx)).toBeNull()
  })
})

describe("the copy series' queries leave AI series alone", () => {
  test("listDue only returns copy series", async () => {
    await socialPostRecurrenceRepository.listDue({ limit: 10 })

    const { params } = render(mocks.chain.where.mock.calls[0]?.[0])
    expect(params).toContain("copy")
  })

  test("listByPosts only returns copy series", async () => {
    await socialPostRecurrenceRepository.listByPosts({
      postIds: ["p1"],
      workspaceId: "w1",
    })

    const { params } = render(mocks.chain.where.mock.calls[0]?.[0])
    expect(params).toContain("copy")
  })
})

describe("the approval rule for publishing", () => {
  test("only an ordinary or an approved post may publish", () => {
    expect(approvalAllowsPublishing(null)).toBe(true)
    expect(approvalAllowsPublishing(undefined)).toBe(true)
    expect(approvalAllowsPublishing("approved")).toBe(true)
    for (const state of ["pending", "expired", "rejected"] as const) {
      expect(approvalAllowsPublishing(state)).toBe(false)
    }
  })

  test("the publisher's scan and its claim both apply it in SQL", async () => {
    execute.mockResolvedValue({ rows: [] })
    const now = new Date()
    await socialPostPublishRepository.claimDue(
      { lateCutoff: now, limit: 5, now, pushBackUntil: now },
      tx,
    )
    const scan = render(execute.mock.calls[0]?.[0]).sql
    expect(scan).toContain(`approval_post."approvalState" IS NULL`)
    expect(scan).toContain(`approval_post."approvalState" = 'approved'`)
    expect(scan).toContain(`approval_post."id" = s."socialPostId"`)

    await socialPostPublishRepository.claim(
      { id: "t1", lateCutoff: now, leaseUntil: now, now, workspaceId: "w1" },
      tx,
    )
    const claim = render(mocks.chain.where.mock.calls.at(-1)?.[0]).sql
    expect(claim).toContain(`approval_post."approvalState" IS NULL`)
    expect(claim).toContain(`"SocialPostTarget"."socialPostId"`)
  })
})
