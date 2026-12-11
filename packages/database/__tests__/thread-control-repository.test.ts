// @vitest-environment node

import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import {
  THREAD_CONTROL_SEEN_REFRESH_MS,
  type ThreadAiExitDecision,
} from "../src/partials/thread-control"
import { contactInboxRepository } from "../src/repositories/contact-inbox/repository"
import { inboxRepository } from "../src/repositories/inbox/repository"
import { integrationMessengerRepository } from "../src/repositories/integration-messenger/repository"
import { integrationWhatsappRepository } from "../src/repositories/integration-whatsapp/repository"
import { inboxModel } from "../src/schema"

const dialect = new PgDialect()
const render = (condition: SQL | undefined) => {
  expect(condition).toBeDefined()
  return dialect.sqlToQuery(condition as SQL)
}

type UpdateChain = {
  set: ReturnType<typeof vi.fn>
  where: ReturnType<typeof vi.fn>
  returning: ReturnType<typeof vi.fn>
}

function createTx(result: unknown[]) {
  const chain: UpdateChain & {
    update: ReturnType<typeof vi.fn>
    select: ReturnType<typeof vi.fn>
    from: ReturnType<typeof vi.fn>
  } = {
    update: vi.fn(),
    set: vi.fn(),
    where: vi.fn(),
    returning: vi.fn(),
    select: vi.fn(),
    from: vi.fn(),
  }
  chain.update.mockReturnValue(chain)
  chain.set.mockReturnValue(chain)
  chain.where.mockReturnValue(chain)
  chain.returning.mockResolvedValue(result)
  // Sub-select used by the workspace-scope `exists`; it is never awaited.
  chain.select.mockReturnValue(chain)
  chain.from.mockReturnValue(chain)
  return chain
}

/** The outer UPDATE's `where`; the shared mock also records the sub-select's. */
const lastWhere = (tx: { where: ReturnType<typeof vi.fn> }): SQL =>
  tx.where.mock.calls.at(-1)?.[0] as SQL

const OCCURRED_AT = new Date("2026-09-29T10:00:00.000Z")

describe("contactInboxRepository.applyThreadControlTransition", () => {
  test("writes the state derived from the event plus role, time and event", async () => {
    const tx = createTx([{ id: "ci-1" }])

    const row = await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "standbyReceived",
        ownerRole: "ai_agent",
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({
      threadControlState: "standby",
      threadOwnerRole: "ai_agent",
      // Role-based channels never name an app: both columns are written null.
      threadOwnerAppId: null,
      threadPreviousOwnerAppId: null,
      threadPreviousOwnerRole: null,
      threadControlUpdatedAt: OCCURRED_AT,
      threadControlLastEvent: "standbyReceived",
      // No provenance or recovery given: both are written null (never left stale).
      threadOwnerRoleSource: null,
      threadOwnerRoleObservedAt: null,
      threadRecovery: null,
    })
    expect(row).toEqual({ id: "ci-1" })
  })

  describe("threadAiExitReason", () => {
    const write = async (aiExit?: ThreadAiExitDecision) => {
      const tx = createTx([{ id: "ci-1" }])
      await contactInboxRepository.applyThreadControlTransition(
        {
          id: "ci-1",
          workspaceId: "ws-1",
          event: "controlPassed",
          ownerRole: null,
          occurredAt: OCCURRED_AT,
          ...(aiExit === undefined ? {} : { aiExit }),
        },
        tx as never,
      )
      return tx
    }
    const written = (tx: UpdateChain) => {
      const [set] = tx.set.mock.calls.at(-1) as [Record<string, unknown>]
      return set.threadAiExitReason as SQL | undefined
    }
    const rendered = async (aiExit: ThreadAiExitDecision) => {
      const value = written(await write(aiExit))
      return render(value)
    }

    test("undefined leaves the column out of the SET", async () => {
      expect(written(await write())).toBeUndefined()
    })

    test("the value is an expression of the CURRENT row, in the same UPDATE as the transition", async () => {
      const { sql, params } = await rendered({ reason: "handedOver" })

      // An exact redelivery keeps the stored value; otherwise the reason is written.
      expect(sql).toContain('"ContactInbox"."threadControlLastEvent" = $')
      expect(sql).toContain("ELSE $")
      expect(sql).toContain('::"threadAiExitReason"')
      expect(params).toEqual(
        expect.arrayContaining(["controlPassed", "handedOver"]),
      )
    })

    test("a null reason clears the column unless the event is a redelivery", async () => {
      const { sql, params } = await rendered({ reason: null })

      expect(sql).toContain('NULL::"threadAiExitReason"')
      expect(params).not.toContain("handedOver")
    })

    test("keepWhileOwned keeps the stored value only while the current row is an unexpired owned thread", async () => {
      const { sql } = await rendered({ reason: null, keepWhileOwned: true })

      expect(sql).toContain('"ContactInbox"."threadControlState" = \'owned\'')
      expect(sql).toContain('"ContactInbox"."threadOwnerExpiresAt" IS NOT NULL')
      expect(sql).toContain('THEN "ContactInbox"."threadAiExitReason" END')
    })

    test("requiresStoredAiOwner writes only over a current AI-held standby that Meta or we named", async () => {
      const { sql } = await rendered({
        reason: "handedOver",
        requiresStoredAiOwner: true,
      })

      expect(sql).toContain('"ContactInbox"."threadControlState" = \'standby\'')
      expect(sql).toContain('"ContactInbox"."threadOwnerRole" = $')
      expect(sql).toContain(
        "\"ContactInbox\".\"threadOwnerRoleSource\" IN ('metaEvent', 'ourAction')",
      )
      expect(sql).toContain(
        '"ContactInbox"."threadOwnerRoleObservedAt" IS NOT NULL',
      )
    })

    test("the activity clock is read at the event time, not at the statement's NOW()", async () => {
      const { sql } = await rendered({ reason: null, keepWhileOwned: true })

      expect(sql).not.toContain("NOW()")
      expect(sql).toContain("::timestamptz")
    })

    test("a stale event is rejected by the guard, so it writes no reason", async () => {
      const tx = createTx([])
      const row = await contactInboxRepository.applyThreadControlTransition(
        {
          id: "ci-1",
          workspaceId: "ws-1",
          event: "controlPassed",
          ownerRole: null,
          aiExit: { reason: "handedOver" },
          occurredAt: OCCURRED_AT,
        },
        tx as never,
      )
      expect(row).toBeNull()
      expect(render(lastWhere(tx)).sql).toContain('"threadControlUpdatedAt"')
    })

    test("a standby copy promoted to the owner delivery clears the reason", async () => {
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
        expect.objectContaining({ threadAiExitReason: null }),
      )
    })
  })

  describe("inheritStandbyOwner", () => {
    const set = async (inheritStandbyOwner?: boolean) => {
      const tx = createTx([{ id: "ci-1" }])
      await contactInboxRepository.applyThreadControlTransition(
        {
          id: "ci-1",
          workspaceId: "ws-1",
          event: "standbyReceived",
          ownerRole: "ai_agent",
          ownerRoleProvenance: { source: "metaEvent", observedAt: OCCURRED_AT },
          ...(inheritStandbyOwner === undefined ? {} : { inheritStandbyOwner }),
          occurredAt: OCCURRED_AT,
        },
        tx as never,
      )
      return tx.set.mock.calls.at(-1)?.[0] as Record<string, unknown>
    }

    test("writes the role and provenance of the input by default", async () => {
      expect(await set()).toMatchObject({
        threadOwnerRole: "ai_agent",
        threadOwnerRoleSource: "metaEvent",
      })
    })

    test("keeps the role of a standby row, and its provenance unless the channel expiry had passed at the event time", async () => {
      const written = await set(true)

      const role = render(written.threadOwnerRole as SQL).sql
      expect(role).toBe(
        `(CASE WHEN "ContactInbox"."threadControlState" = 'standby' THEN "ContactInbox"."threadOwnerRole" END)`,
      )
      for (const column of [
        "threadOwnerRoleSource",
        "threadOwnerRoleObservedAt",
      ] as const) {
        const { sql, params } = render(written[column] as SQL)
        // Never nulled by the 24h clock: that rule is the reader's freshness check.
        expect(sql).toContain(`THEN "ContactInbox"."${column}" END`)
        expect(sql).toContain(
          `"ContactInbox"."threadControlState" = 'standby' AND NOT ("ContactInbox"."threadOwnerExpiresAt" IS NOT NULL AND "ContactInbox"."threadOwnerExpiresAt" <= $1::timestamptz)`,
        )
        expect(params).toEqual([OCCURRED_AT.toISOString()])
      }
    })
  })

  describe("threadOwnerExpiresAt", () => {
    const EXPIRES_AT = new Date("2026-09-30T10:00:00.000Z")
    const write = async (threadOwnerExpiresAt?: Date | null) => {
      const tx = createTx([{ id: "ci-1" }])
      await contactInboxRepository.applyThreadControlTransition(
        {
          id: "ci-1",
          workspaceId: "ws-1",
          event: "standbyReceived",
          ownerRole: null,
          occurredAt: OCCURRED_AT,
          ...(threadOwnerExpiresAt === undefined
            ? {}
            : { threadOwnerExpiresAt }),
        },
        tx as never,
      )
      return tx
    }

    test("a Date sets the column", async () => {
      const tx = await write(EXPIRES_AT)
      expect(tx.set).toHaveBeenCalledWith(
        expect.objectContaining({ threadOwnerExpiresAt: EXPIRES_AT }),
      )
    })

    test("null clears the column", async () => {
      const tx = await write(null)
      expect(tx.set).toHaveBeenCalledWith(
        expect.objectContaining({ threadOwnerExpiresAt: null }),
      )
    })

    test("undefined (and the WhatsApp path, which never provides it) leaves the column out of the SET", async () => {
      for (const tx of [await write(undefined), await write()]) {
        const [set] = tx.set.mock.calls.at(-1) as [Record<string, unknown>]
        expect("threadOwnerExpiresAt" in set).toBe(false)
      }
    })

    test("the expiry is not part of the transition guard", async () => {
      const withExpiry = createTx([{ id: "ci-1" }])
      const without = createTx([{ id: "ci-1" }])
      const input = {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "standbyReceived" as const,
        ownerRole: null,
        occurredAt: OCCURRED_AT,
      }
      await contactInboxRepository.applyThreadControlTransition(
        { ...input, threadOwnerExpiresAt: EXPIRES_AT },
        withExpiry as never,
      )
      await contactInboxRepository.applyThreadControlTransition(
        input,
        without as never,
      )
      const a = render(lastWhere(withExpiry))
      const b = render(lastWhere(without))
      expect(a.sql).toBe(b.sql)
      expect(JSON.stringify(a.params)).toBe(JSON.stringify(b.params))
    })
  })

  test("writes the owner and previous-owner app ids of an app-id channel", async () => {
    const tx = createTx([{ id: "ci-1" }])

    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "passed",
        ownerRole: null,
        ownerAppId: "app-target",
        previousOwnerAppId: "app-us",
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        threadOwnerAppId: "app-target",
        threadPreviousOwnerAppId: "app-us",
      }),
    )
  })

  test("writes the previous-owner role of a role-based channel", async () => {
    const tx = createTx([{ id: "ci-1" }])

    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "controlTaken",
        ownerRole: "customer_service",
        previousOwnerRole: "ai_agent",
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({ threadPreviousOwnerRole: "ai_agent" }),
    )
  })

  test("the idempotent branch compares the owner app id (null vs null for role-based channels)", async () => {
    const roleBased = createTx([])
    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "controlPassed",
        ownerRole: "escalation",
        occurredAt: OCCURRED_AT,
      },
      roleBased as never,
    )
    const roleBasedGuard = render(lastWhere(roleBased))
    expect(roleBasedGuard.sql).toContain(
      '"threadOwnerAppId" IS NOT DISTINCT FROM $',
    )
    // The comparison parameter is null (inert for WhatsApp), not an app id.
    expect(roleBasedGuard.params).toContain(null)

    const appBased = createTx([])
    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "passed",
        ownerRole: null,
        ownerAppId: "app-b",
        occurredAt: OCCURRED_AT,
      },
      appBased as never,
    )
    expect(render(lastWhere(appBased)).params).toContain("app-b")
  })

  test("returns null when the guard rejects the event as stale", async () => {
    const tx = createTx([])

    const row = await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "released",
        ownerRole: null,
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    expect(row).toBeNull()
  })

  test("guard scopes by id and workspace and orders by timestamp then precedence", async () => {
    const tx = createTx([])

    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "taken",
        ownerRole: "escalation",
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"ContactInbox"."id" = $')
    expect(sql).toContain("exists")
    expect(sql).toContain('"threadControlUpdatedAt" is null')
    expect(sql).toContain('"threadControlUpdatedAt" < $')
    expect(sql).toContain('"threadControlUpdatedAt" = $')
    expect(sql).toContain('"threadControlLastEvent" in (')
    expect(sql).toContain("IS NOT DISTINCT FROM")
    expect(params).toContain("ci-1")
    // The workspace scope is the `exists` sub-select on Inbox (first `where`).
    expect(render(tx.where.mock.calls[0][0]).params).toContain("ws-1")
    // `taken` outranks the inferred and outbound-call events, never itself or Meta's.
    expect(params).toEqual(
      expect.arrayContaining([
        "inboundReceived",
        "standbyReceived",
        "serviceSent",
        "serviceRejected",
        "passed",
        "released",
      ]),
    )
    expect(params).not.toContain("controlPassed")
    expect(params).not.toContain("controlTaken")
  })

  test("the standby-copy promotion is guarded to the exact standby copy in the workspace", async () => {
    const copyAt = new Date("2026-09-29T09:59:59.000Z")
    const tx = createTx([{ id: "ci-1" }])

    const row = await contactInboxRepository.promoteStandbyToOwnerDelivery(
      { id: "ci-1", workspaceId: "ws-1", ownerRole: null, occurredAt: copyAt },
      tx as never,
    )

    const { params } = render(lastWhere(tx))
    expect(params).toEqual(
      expect.arrayContaining(["ci-1", "standbyReceived", copyAt.toISOString()]),
    )
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({
        threadControlState: "owned",
        threadControlLastEvent: "inboundReceived",
        threadControlUpdatedAt: copyAt,
      }),
    )
    expect(row).toEqual({ id: "ci-1" })
  })

  test("the lowest-precedence event has no outranked list, only redelivery on a tie", async () => {
    const tx = createTx([])

    await contactInboxRepository.applyThreadControlTransition(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        event: "inboundReceived",
        ownerRole: null,
        occurredAt: OCCURRED_AT,
      },
      tx as never,
    )

    const { sql } = render(lastWhere(tx))
    expect(sql).not.toContain('"threadControlLastEvent" in (')
    expect(sql).toContain('"threadControlLastEvent" = $')
  })
})

describe("contactInboxRepository.setStandbyThreadOwnerExpiresAt", () => {
  const EXPIRES_AT = new Date("2026-09-30T10:00:00.000Z")
  const OBSERVED_AT = new Date("2026-09-29T10:00:00.000Z")

  test("writes only the expiry, guarded to the same standby owner in the workspace", async () => {
    const tx = createTx([{ id: "ci-1" }])

    const row = await contactInboxRepository.setStandbyThreadOwnerExpiresAt(
      {
        id: "ci-1",
        workspaceId: "ws-1",
        ownerAppId: "app-partner",
        observedUpdatedAt: OBSERVED_AT,
        threadOwnerExpiresAt: EXPIRES_AT,
      },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({ threadOwnerExpiresAt: EXPIRES_AT })
    const { sql: text, params } = render(lastWhere(tx))
    expect(text).toContain("IS NOT DISTINCT FROM")
    expect(params).toEqual(
      expect.arrayContaining([
        "ci-1",
        "standby",
        "app-partner",
        OBSERVED_AT.toISOString(),
      ]),
    )
    expect(row).toEqual({ id: "ci-1" })
  })

  test("returns null when the thread moved on", async () => {
    const tx = createTx([])
    await expect(
      contactInboxRepository.setStandbyThreadOwnerExpiresAt(
        {
          id: "ci-1",
          workspaceId: "ws-1",
          ownerAppId: null,
          observedUpdatedAt: null,
          threadOwnerExpiresAt: null,
        },
        tx as never,
      ),
    ).resolves.toBeNull()
  })
})

describe("contactInboxRepository.listThreadControlledByContactIds", () => {
  test("returns [] without querying for an empty id list", async () => {
    const tx = { select: vi.fn() }

    const rows = await contactInboxRepository.listThreadControlledByContactIds(
      { workspaceId: "ws-1", contactIds: [] },
      tx as never,
    )

    expect(rows).toEqual([])
    expect(tx.select).not.toHaveBeenCalled()
  })

  test("joins Inbox scoped to the workspace and filters owned rows in one query", async () => {
    const chain = {
      select: vi.fn(),
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
    }
    chain.select.mockReturnValue(chain)
    chain.from.mockReturnValue(chain)
    chain.innerJoin.mockReturnValue(chain)
    chain.where.mockResolvedValue([{ id: "ci-1" }])

    const rows = await contactInboxRepository.listThreadControlledByContactIds(
      { workspaceId: "ws-1", contactIds: ["c-1", "c-2"] },
      chain as never,
    )

    expect(rows).toEqual([{ id: "ci-1" }])
    expect(chain.select).toHaveBeenCalledTimes(1)
    const join = render(chain.innerJoin.mock.calls[0][1])
    expect(join.params).toContain("ws-1")
    const where = render(chain.where.mock.calls[0][0])
    expect(where.sql).toContain('"contactId" in (')
    expect(where.params).toEqual(
      expect.arrayContaining(["c-1", "c-2", "owned"]),
    )
  })
})

describe("inboxRepository.touchThreadControlSeen", () => {
  const seenAt = new Date("2026-09-29T10:00:00.000Z")

  test("sets the timestamp guarded by workspace and a SQL-side throttle", async () => {
    const tx = createTx([{ id: "inbox-1" }])

    const written = await inboxRepository.touchThreadControlSeen(
      { workspaceId: "ws-1", inboxId: "inbox-1", seenAt },
      tx as never,
    )

    expect(written).toBe(true)
    expect(tx.set).toHaveBeenCalledWith({ threadControlSeenAt: seenAt })
    const { sql, params } = render(lastWhere(tx))
    expect(sql).toContain('"threadControlSeenAt" is null')
    expect(sql).toContain('"threadControlSeenAt" < $')
    expect(params).toEqual(
      expect.arrayContaining([
        "inbox-1",
        "ws-1",
        new Date(
          seenAt.getTime() - THREAD_CONTROL_SEEN_REFRESH_MS,
        ).toISOString(),
      ]),
    )
  })

  test("reports false when the throttle skipped the write", async () => {
    const tx = createTx([])

    const written = await inboxRepository.touchThreadControlSeen(
      { workspaceId: "ws-1", inboxId: "inbox-1", seenAt },
      tx as never,
    )

    expect(written).toBe(false)
  })
})

describe("integrationWhatsappRepository.updateHandoverResumeFlow", () => {
  test("sets the flow, scoped by workspace and integration", async () => {
    const tx = createTx([{ id: "iw-1", handoverResumeFlowId: "flow-1" }])

    const row = await integrationWhatsappRepository.updateHandoverResumeFlow(
      { id: "iw-1", workspaceId: "ws-1", handoverResumeFlowId: "flow-1" },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({ handoverResumeFlowId: "flow-1" })
    const { params } = render(lastWhere(tx))
    expect(params).toEqual(expect.arrayContaining(["iw-1", "ws-1"]))
    expect(row).toEqual({ id: "iw-1", handoverResumeFlowId: "flow-1" })
  })

  test("clears the flow with null", async () => {
    const tx = createTx([{ id: "iw-1", handoverResumeFlowId: null }])

    await integrationWhatsappRepository.updateHandoverResumeFlow(
      { id: "iw-1", workspaceId: "ws-1", handoverResumeFlowId: null },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({ handoverResumeFlowId: null })
  })

  test("returns null when the integration is not in the workspace", async () => {
    const tx = createTx([])

    const row = await integrationWhatsappRepository.updateHandoverResumeFlow(
      { id: "iw-1", workspaceId: "other", handoverResumeFlowId: "flow-1" },
      tx as never,
    )

    expect(row).toBeNull()
  })
})

describe("integrationMessengerRepository.updateHandoverResumeFlow", () => {
  test("sets the flow, scoped by workspace and integration", async () => {
    const tx = createTx([{ id: "im-1", handoverResumeFlowId: "flow-1" }])

    const row = await integrationMessengerRepository.updateHandoverResumeFlow(
      { id: "im-1", workspaceId: "ws-1", handoverResumeFlowId: "flow-1" },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({ handoverResumeFlowId: "flow-1" })
    const { params } = render(lastWhere(tx))
    expect(params).toEqual(expect.arrayContaining(["im-1", "ws-1"]))
    expect(row).toEqual({ id: "im-1", handoverResumeFlowId: "flow-1" })
  })

  test("clears the flow with null", async () => {
    const tx = createTx([{ id: "im-1", handoverResumeFlowId: null }])

    await integrationMessengerRepository.updateHandoverResumeFlow(
      { id: "im-1", workspaceId: "ws-1", handoverResumeFlowId: null },
      tx as never,
    )

    expect(tx.set).toHaveBeenCalledWith({ handoverResumeFlowId: null })
  })

  test("returns null when the integration is not in the workspace", async () => {
    const tx = createTx([])

    const row = await integrationMessengerRepository.updateHandoverResumeFlow(
      { id: "im-1", workspaceId: "other", handoverResumeFlowId: "flow-1" },
      tx as never,
    )

    expect(row).toBeNull()
  })
})

describe("integrationWhatsappRepository.findAllConnectedForWebhookSubscription", () => {
  test("joins the inbox and keeps only connected inboxes", async () => {
    const rows = [{ id: "i-1", workspaceId: "ws-1", wabaId: "w-1", auth: {} }]
    const chain = {
      select: vi.fn(),
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
    }
    chain.select.mockReturnValue(chain)
    chain.from.mockReturnValue(chain)
    chain.innerJoin.mockReturnValue(chain)
    chain.where.mockResolvedValue(rows)

    const result =
      await integrationWhatsappRepository.findAllConnectedForWebhookSubscription(
        chain as never,
      )

    expect(result).toBe(rows)
    expect(chain.innerJoin).toHaveBeenCalledTimes(1)
    const [joinTable, joinOn] = chain.innerJoin.mock.calls[0] ?? []
    expect(joinTable).toBe(inboxModel)
    expect(render(joinOn as SQL).sql).toBe(
      '"Inbox"."id" = "IntegrationWhatsapp"."inboxId"',
    )
    const where = render(chain.where.mock.calls[0]?.[0] as SQL)
    expect(where.sql).toBe('"Inbox"."status" = $1')
    expect(where.params).toEqual(["connected"])
  })
})

describe("contactInboxRepository.findModelByIdForWorkspace", () => {
  const buildChain = (rows: unknown[]) => {
    const chain = {
      select: vi.fn(),
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      limit: vi.fn(),
    }
    chain.select.mockReturnValue(chain)
    chain.from.mockReturnValue(chain)
    chain.innerJoin.mockReturnValue(chain)
    chain.where.mockReturnValue(chain)
    chain.limit.mockResolvedValue(rows)
    return chain
  }

  test("returns the full contact inbox row, joined to the workspace's inbox", async () => {
    const contactInbox = { id: "ci-1", threadControlState: "owned" }
    const chain = buildChain([{ contactInbox }])

    const row = await contactInboxRepository.findModelByIdForWorkspace(
      { id: "ci-1", workspaceId: "ws-1" },
      chain as never,
    )

    expect(row).toBe(contactInbox)
    const [joinTable, joinOn] = chain.innerJoin.mock.calls[0] ?? []
    expect(joinTable).toBe(inboxModel)
    const on = render(joinOn as SQL)
    expect(on.sql).toContain('"Inbox"."workspaceId"')
    expect(on.params).toEqual(["ws-1"])
  })

  test("returns null for an unknown id or another workspace", async () => {
    const chain = buildChain([])

    const row = await contactInboxRepository.findModelByIdForWorkspace(
      { id: "ci-1", workspaceId: "other" },
      chain as never,
    )

    expect(row).toBeNull()
  })
})
