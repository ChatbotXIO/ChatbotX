// @vitest-environment node

import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import { contactInboxAiReplyWatchRepository as repository } from "../src/repositories/contact-inbox/ai-reply-watch"
import { contactInboxRepository } from "../src/repositories/contact-inbox/repository"
import { integrationWhatsappRepository } from "../src/repositories/integration-whatsapp/repository"

const dialect = new PgDialect()
const render = (condition: SQL | undefined) => {
  expect(condition).toBeDefined()
  return dialect.sqlToQuery(condition as SQL)
}

type Chain = Record<string, ReturnType<typeof vi.fn>>

/** A chainable stand-in for a drizzle query; awaiting `returning`/`limit` resolves `result`. */
function createTx(result: unknown[]) {
  const chain: Chain = {}
  for (const name of [
    "update",
    "set",
    "where",
    "select",
    "from",
    "orderBy",
    "groupBy",
    "for",
  ]) {
    chain[name] = vi.fn().mockReturnValue(chain)
  }
  chain.returning = vi.fn().mockResolvedValue(result)
  chain.limit = vi.fn().mockReturnValue(
    Object.assign(Promise.resolve(result), chain, {
      limit: chain.limit,
    }),
  )
  return chain
}

const lastWhere = (tx: Chain): SQL => tx.where.mock.calls.at(-1)?.[0] as SQL
const SUSPENSION_LIFT =
  /CASE WHEN .*"autoTakeSuspendedAt" < \$1::timestamptz THEN NULL ELSE/
const SINCE = new Date("2026-12-01T12:00:00.000Z")
const NEWER_FAILURE_KEPT = /lastSyncFailedAt'.*> \$1 THEN/s

describe("contactInboxAiReplyWatchRepository.arm", () => {
  test("starts pending with the generation bumped, and returns the row", async () => {
    const tx = createTx([{ id: "ci-1", aiReplyWatchGeneration: 4 }])
    const row = await repository.arm(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        expectedGeneration: 3,
        since: SINCE,
        messageId: "m-1",
      },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith({
      aiReplyWatchOutcome: "pending",
      aiReplyWatchSince: SINCE,
      aiReplyWatchMessageId: "m-1",
      aiReplyWatchGeneration: 4,
    })
    expect(row).toEqual({ id: "ci-1", aiReplyWatchGeneration: 4 })
  })

  test("a row that never had a watch starts at generation 1", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await repository.arm(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        expectedGeneration: null,
        since: SINCE,
        messageId: "m-1",
      },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({ aiReplyWatchGeneration: 1 }),
    )
  })

  test("the CAS is in the WHERE: the generation read, and only from no watch or a settled one", async () => {
    const tx = createTx([])
    const row = await repository.arm(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        expectedGeneration: 3,
        since: SINCE,
        messageId: "m-1",
      },
      tx as never,
    )
    expect(row).toBeNull()
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"aiReplyWatchGeneration" IS NOT DISTINCT FROM')
    expect(sql).toContain('"aiReplyWatchOutcome" is null')
    expect(sql).toContain('"aiReplyWatchOutcome" in')
    expect(params).toEqual(
      expect.arrayContaining(["ci-1", 3, "autoTaken", "flagged"]),
    )
    expect(params).not.toContain("pending")
  })
})

describe("contactInboxAiReplyWatchRepository.clear", () => {
  test("goes back to no watch and bumps the generation", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await repository.clear(
      { id: "ci-1", workspaceId: "ws-1", fromOutcomes: ["pending", "flagged"] },
      tx as never,
    )
    const [set] = tx.set.mock.calls.at(-1) as [Record<string, unknown>]
    expect(set).toMatchObject({
      aiReplyWatchOutcome: null,
      aiReplyWatchSince: null,
      aiReplyWatchMessageId: null,
    })
    expect(render(set.aiReplyWatchGeneration as SQL).sql).toContain(
      'COALESCE("ContactInbox"."aiReplyWatchGeneration", 0) + 1',
    )
  })

  test("a reply keeps its own time in the since column instead of clearing it", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await repository.clear(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        fromOutcomes: ["pending"],
        keepSinceAs: SINCE,
      },
      tx as never,
    )
    const [set] = tx.set.mock.calls.at(-1) as [Record<string, unknown>]
    expect(set).toMatchObject({
      aiReplyWatchOutcome: null,
      aiReplyWatchSince: SINCE,
    })
  })

  test("applies only to the listed outcomes", async () => {
    const tx = createTx([])
    await repository.clear(
      { id: "ci-1", workspaceId: "ws-1", fromOutcomes: ["pending", "flagged"] },
      tx as never,
    )
    const { params } = render(lastWhere(tx))
    expect(params).toEqual(expect.arrayContaining(["pending", "flagged"]))
    expect(params).not.toContain("autoTaken")
  })

  test("a generation and a reply time narrow it further; without them they are absent", async () => {
    const narrow = createTx([])
    await repository.clear(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        fromOutcomes: ["pending"],
        expectedGeneration: 2,
        repliedAfterSince: SINCE,
      },
      narrow as never,
    )
    const narrowed = render(lastWhere(narrow))
    expect(narrowed.sql).toContain('"aiReplyWatchGeneration" =')
    expect(narrowed.sql).toContain('"aiReplyWatchSince" <')
    expect(narrowed.params).toEqual(
      expect.arrayContaining([2, SINCE.toISOString()]),
    )

    const wide = createTx([])
    await repository.clear(
      { id: "ci-1", workspaceId: "ws-1", fromOutcomes: ["pending"] },
      wide as never,
    )
    const wideSql = render(lastWhere(wide)).sql
    expect(wideSql).not.toContain('"aiReplyWatchGeneration" =')
    expect(wideSql).not.toContain('"aiReplyWatchSince" <')
  })
})

describe("contactInboxAiReplyWatchRepository.settle", () => {
  test("sets the outcome without bumping the generation, only from pending of that generation", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await repository.settle(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        expectedGeneration: 5,
        outcome: "autoTaken",
      },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith({ aiReplyWatchOutcome: "autoTaken" })
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"aiReplyWatchOutcome" =')
    expect(sql).toContain('"aiReplyWatchGeneration" =')
    expect(params).toEqual(expect.arrayContaining(["pending", 5]))
  })
})

describe("contactInboxAiReplyWatchRepository counts and pages", () => {
  test("counts group by outcome, with autoTaken limited to the window, and fill the missing outcomes with 0", async () => {
    const tx = createTx([])
    tx.groupBy.mockResolvedValue([
      { outcome: "pending", count: 2 },
      { outcome: "autoTaken", count: 7 },
    ])
    const counts = await repository.countByOutcome(
      { workspaceId: "ws-1", inboxId: "in-1", autoTakenSince: SINCE },
      tx as never,
    )
    expect(counts).toEqual({ pending: 2, autoTaken: 7, flagged: 0 })
    const { sql } = render(lastWhere(tx))
    expect(sql).toContain('"aiReplyWatchOutcome" is not null')
    expect(sql).toContain('"aiReplyWatchSince" >')
  })

  test("a page is keyset-ordered by id after the cursor and bounded by the limit", async () => {
    const tx = createTx([{ id: "10" }])
    await expect(
      repository.listByOutcome(
        {
          workspaceId: "ws-1",
          inboxId: "in-1",
          outcomes: ["flagged"],
          autoTakenSince: SINCE,
          afterId: "9",
          limit: 26,
        },
        tx as never,
      ),
    ).resolves.toEqual([{ id: "10" }])
    expect(tx.limit).toHaveBeenCalledWith(26)
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"ContactInbox"."id" >')
    expect(params).toEqual(expect.arrayContaining(["9", "in-1", "flagged"]))
  })

  test("without a cursor the page starts at the beginning", async () => {
    const tx = createTx([])
    await repository.listByOutcome(
      {
        workspaceId: "ws-1",
        inboxId: "in-1",
        outcomes: ["pending"],
        autoTakenSince: SINCE,
        limit: 5,
      },
      tx as never,
    )
    expect(render(lastWhere(tx)).sql).not.toContain('"ContactInbox"."id" >')
  })

  test("the stale-pending sweep reads pending rows armed before the cutoff, in id order, bounded", async () => {
    const tx = createTx([])
    await repository.listStalePending(
      { armedBefore: SINCE, limit: 100 },
      tx as never,
    )
    expect(tx.limit).toHaveBeenCalledWith(100)
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"aiReplyWatchSince" <')
    expect(params).toEqual(
      expect.arrayContaining(["pending", SINCE.toISOString()]),
    )
  })
})

describe("batched clears", () => {
  test("the retention sweep reads one bounded, locked batch of autoTaken rows and clears them", async () => {
    const tx = createTx([{ id: "1" }, { id: "2" }])
    await expect(
      repository.clearExpiredAutoTaken(
        { startedBefore: SINCE, limit: 500 },
        tx as never,
      ),
    ).resolves.toBe(2)
    expect(tx.limit).toHaveBeenCalledWith(500)
    expect(tx.for).toHaveBeenCalledWith("update", { skipLocked: true })
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        aiReplyWatchOutcome: null,
        aiReplyWatchSince: null,
      }),
    )
  })

  test("inferred owner labels go back to unknown, a batch at a time, and return the ids cleared", async () => {
    const tx = createTx([{ id: "11" }, { id: "12" }])
    await expect(
      repository.clearInferredOwnerLabels(
        { workspaceId: "ws-1", inboxId: "in-1", afterId: "10", limit: 500 },
        tx as never,
      ),
    ).resolves.toEqual(["11", "12"])
    expect(tx.set).toHaveBeenCalledWith({
      threadOwnerRole: null,
      threadOwnerRoleSource: null,
      threadOwnerRoleObservedAt: null,
    })
    expect(tx.limit).toHaveBeenCalledWith(500)
    expect(tx.for).toHaveBeenCalledWith("update", { skipLocked: true })
    // The inner select carries the index-served predicate; the UPDATE re-checks it.
    const predicates = tx.where.mock.calls.map(([where]) =>
      render(where as SQL),
    )
    const joined = predicates.map((p) => p.sql).join(" | ")
    expect(joined).toContain('"threadControlState" =')
    expect(joined).toContain('"threadOwnerRole" =')
    expect(joined).toContain('"threadOwnerRoleSource" =')
    const params = predicates.flatMap((p) => p.params)
    expect(params).toEqual(
      expect.arrayContaining(["standby", "ai_agent", "inferredLiveEveryone"]),
    )
  })
})

describe("provenance and recovery on the thread transition", () => {
  const OCCURRED_AT = new Date("2026-12-01T10:00:00.000Z")
  const input = {
    id: "ci-1",
    workspaceId: "ws-1",
    event: "controlTaken" as const,
    ownerRole: "utility" as const,
    occurredAt: OCCURRED_AT,
  }

  test("the label's source and time are written in the same guarded UPDATE as the role", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await contactInboxRepository.applyThreadControlTransition(
      {
        ...input,
        ownerRoleProvenance: { source: "metaEvent", observedAt: OCCURRED_AT },
      },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        threadOwnerRole: "utility",
        threadOwnerRoleSource: "metaEvent",
        threadOwnerRoleObservedAt: OCCURRED_AT,
        threadRecovery: null,
      }),
    )
  })

  test("without provenance both columns are cleared, so a label never outlives its role", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await contactInboxRepository.applyThreadControlTransition(
      input,
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
      }),
    )
  })

  test("an automatic take stores its recovery; any other transition clears it", async () => {
    const recovery = {
      recoveryReason: "agentOff" as const,
      takenThreadControlUpdatedAt: null,
    }
    const taken = createTx([{ id: "ci-1" }])
    await contactInboxRepository.applyThreadControlTransition(
      { ...input, event: "taken", ownerRole: null, recovery },
      taken as never,
    )
    expect(taken.set).toHaveBeenCalledWith(
      expect.objectContaining({ threadRecovery: recovery }),
    )
    const other = createTx([{ id: "ci-1" }])
    await contactInboxRepository.applyThreadControlTransition(
      input,
      other as never,
    )
    expect(other.set).toHaveBeenCalledWith(
      expect.objectContaining({ threadRecovery: null }),
    )
  })

  test("promoting a standby copy clears the recovery and any label", async () => {
    const tx = createTx([{ id: "ci-1" }])
    await contactInboxRepository.promoteStandbyToOwnerDelivery(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        ownerRole: null,
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        threadRecovery: null,
        threadOwnerRoleSource: null,
        threadOwnerRoleObservedAt: null,
      }),
    )
  })
})

describe("integrationWhatsappRepository routing roles", () => {
  const snapshot = (roles: string[], enabled = true) => ({
    enabled,
    roles,
    isStandby: true,
    checkedAt: "2026-12-01T10:00:00.000Z",
  })
  const store = async (routingRoles: ReturnType<typeof snapshot>) => {
    const tx = createTx([{ id: "iw-1" }])
    await integrationWhatsappRepository.updateRoutingRolesIfNewer(
      { id: "iw-1", workspaceId: "ws-1", routingRoles },
      tx as never,
    )
    return tx
  }

  test("a snapshot that shows escalation lifts the auto-take suspension in the same statement", async () => {
    const tx = await store(snapshot(["calls", "escalation"]))
    const [set] = tx.set.mock.calls.at(-1) as [{ autoTakeSuspendedAt: SQL }]
    const { sql, params } = render(set.autoTakeSuspendedAt)
    // Lifted only when the suspension is OLDER than this snapshot's lookup time:
    // a sync that started before the refusal (T0 < T1) keeps it.
    expect(sql).toMatch(SUSPENSION_LIFT)
    expect(params).toEqual(["2026-12-01T10:00:00.000Z"])
  })

  test("a failure newer than the snapshot's lookup survives the write (decided in the statement)", async () => {
    const tx = await store(snapshot(["calls"]))
    const [set] = tx.set.mock.calls.at(-1) as [{ routingRoles: SQL }]
    const { sql, params } = render(set.routingRoles)
    expect(sql).toContain("'lastSyncFailedAt'")
    expect(sql).toMatch(NEWER_FAILURE_KEPT)
    expect(params[0]).toBe("2026-12-01T10:00:00.000Z")
  })

  test.each([
    ["without escalation", snapshot(["calls"])],
    ["with routing off", snapshot(["escalation"], false)],
  ])("a snapshot %s leaves the suspension alone", async (_name, routingRoles) => {
    const tx = await store(routingRoles)
    const [set] = tx.set.mock.calls.at(-1) as [Record<string, unknown>]
    expect("autoTakeSuspendedAt" in set).toBe(false)
  })

  test("a failed check is written beside the snapshot, only over an older failure, and only when a snapshot exists", async () => {
    const tx = createTx([{ id: "iw-1" }])
    await integrationWhatsappRepository.markRoutingRolesSyncFailed(
      { id: "iw-1", workspaceId: "ws-1", failedAt: "2026-12-01T11:00:00.000Z" },
      tx as never,
    )
    const [set] = tx.set.mock.calls.at(-1) as [{ routingRoles: SQL }]
    expect(render(set.routingRoles).sql).toContain("jsonb_set")
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"routingRoles" IS NOT NULL')
    expect(sql).toContain("lastSyncFailedAt")
    expect(params).toContain("2026-12-01T11:00:00.000Z")
  })

  test("suspending keeps the first suspension time", async () => {
    const tx = createTx([{ id: "iw-1" }])
    const at = new Date("2026-12-01T11:00:00.000Z")
    await integrationWhatsappRepository.suspendAutoTake(
      { id: "iw-1", workspaceId: "ws-1", suspendedAt: at },
      tx as never,
    )
    expect(tx.set).toHaveBeenCalledWith({ autoTakeSuspendedAt: at })
    expect(render(lastWhere(tx)).sql).toContain('"autoTakeSuspendedAt" is null')
  })
})
