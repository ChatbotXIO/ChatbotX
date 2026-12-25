import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { publishFanOutRepository } from "../src/repositories/publish-destination/fan-out"

const dialect = new PgDialect()

/** A client whose select chains record each `where` clause as rendered SQL. */
const recordingClient = () => {
  const wheres: { params: unknown[]; sql: string }[] = []
  let inserts = 0
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    limit: async () => [],
    orderBy: () => chain,
    where: (clause: SQL) => {
      const { params, sql } = dialect.sqlToQuery(clause)
      wheres.push({ params, sql })
      return chain
    },
  }
  const tx = {
    insert: () => {
      inserts += 1
      return {}
    },
    select: () => chain,
  } as unknown as DatabaseClient
  return { inserts: () => inserts, tx, wheres }
}

const query = {
  clientId: "app-1",
  facebookUserId: "fb-1",
  kinds: ["messenger", "instagramFacebook"] as (
    | "messenger"
    | "instagramFacebook"
  )[],
  limit: 10,
  pageIds: ["p1", "p2"],
  workspaceId: "w1",
}

describe("publishFanOutRepository.findCandidates guards", () => {
  test("every table is filtered by workspace, connected inbox, app client id and stored authorizer", async () => {
    const { tx, wheres } = recordingClient()

    await publishFanOutRepository.findCandidates(
      { ...query, excludeIntegrationId: "selected" },
      tx,
    )

    expect(wheres).toHaveLength(2)
    for (const where of wheres) {
      expect(where.sql).toContain('"workspaceId" = $')
      expect(where.sql).toContain('"pageId" in')
      expect(where.sql).toContain('"id" <> $')
      expect(where.sql).toContain('"status" = $')
      expect(where.sql).toContain("->> 'clientId'")
      expect(where.sql).toContain("->> 'userId'")
      expect(where.params).toEqual(
        expect.arrayContaining([
          "w1",
          "p1",
          "p2",
          "selected",
          "connected",
          "app-1",
          "fb-1",
        ]),
      )
    }
    expect(wheres[1]?.params).toContain("facebook")
  })

  test("only the Messenger table leaves out Pages connected with a pasted System User token", async () => {
    const { tx, wheres } = recordingClient()

    await publishFanOutRepository.findCandidates(query, tx)

    const [messenger, instagram] = wheres
    expect(messenger?.sql).toContain("->> 'loginType'")
    expect(messenger?.sql).toContain("<> $")
    expect(messenger?.params).toContain("systemUser")
    expect(instagram?.sql).not.toContain("loginType")
  })

  test("only the requested kinds are read and nothing is ever inserted", async () => {
    const { inserts, tx, wheres } = recordingClient()

    await publishFanOutRepository.findCandidates(
      { ...query, kinds: ["messenger"] },
      tx,
    )

    expect(wheres).toHaveLength(1)
    expect(inserts()).toBe(0)
  })

  test("no pages means no query", async () => {
    const select = vi.fn()
    const tx = { select } as unknown as DatabaseClient

    const rows = await publishFanOutRepository.findCandidates(
      { ...query, pageIds: [] },
      tx,
    )

    expect(rows).toEqual([])
    expect(select).not.toHaveBeenCalled()
  })
})

describe("publishFanOutRepository.lockUnchangedCandidate", () => {
  const lockInput = (kind: "messenger" | "instagramFacebook") => ({
    authorizedAt: new Date("2026-12-25T00:00:00Z"),
    candidate: { id: "i1", inboxId: "b1", kind },
    clientId: "app-1",
    facebookUserId: "fb-1",
    workspaceId: "w1",
  })

  const recordedLock = async (kind: "messenger" | "instagramFacebook") => {
    const { tx, wheres } = recordingClient()
    // `lockUnchangedCandidate` ends its chain with `.for("update")`.
    const select = (tx as unknown as { select: () => Record<string, unknown> })
      .select
    ;(tx as unknown as { select: () => unknown }).select = () => {
      const chain = select() as { limit: () => unknown }
      chain.limit = () => ({ for: async () => [] })
      return chain
    }
    await publishFanOutRepository.lockUnchangedCandidate(lockInput(kind), tx)
    return wheres[0]
  }

  test("re-checks, under the row lock, that a Messenger row was not converted to a System User token since it was listed", async () => {
    const where = await recordedLock("messenger")

    expect(where?.sql).toContain("->> 'loginType'")
    expect(where?.params).toContain("systemUser")
  })

  test("an Instagram row has no such login", async () => {
    const where = await recordedLock("instagramFacebook")

    expect(where?.sql).not.toContain("loginType")
  })
})
