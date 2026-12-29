// @vitest-environment node

/**
 * Real-Postgres coverage for the connect-link repository's atomic guards:
 * single-winner consume, session binding, SKIP LOCKED callback claims and
 * purge. Transactional fixtures roll back; the two-connection races commit a
 * fixture and delete its workspace (links cascade) afterwards.
 */

import { eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { connectLinkRepository } from "../../src/repositories/connect-link/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

const FUTURE = new Date(Date.now() + 60 * 60 * 1000)
const PAST = new Date(Date.now() - 60 * 60 * 1000)
let counter = 0

const seedWorkspace = async (tx: DatabaseClient) => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `cl-${Date.now()}-${Math.random()}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "connect-link-test", ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  return { workspaceId: workspace.id, ownerId: owner.id }
}

const seedLink = async (
  tx: DatabaseClient,
  workspaceId: string,
  overrides: Partial<typeof schema.connectLinkModel.$inferInsert> = {},
) => {
  counter += 1
  return await connectLinkRepository.insert(
    {
      workspaceId,
      provider: "messenger",
      tokenHash: `cl-hash-${Date.now()}-${counter}-${Math.random()}`,
      tokenPrefix: "cbx_cl_test",
      expiresAt: FUTURE,
      // CHECK: a consumed link always records its resulting connection.
      ...(overrides.consumedAt ? { resultConnectionId: "conn-seed" } : {}),
      ...overrides,
    },
    tx,
  )
}

const consumeInput = (id: string, sessionId: string) => ({
  id,
  sessionId,
  resultConnectionId: "conn-1",
})

describe.skipIf(!databaseUrl)("ConnectLink repository against Postgres", () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client.end()
  })

  const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
    withRolledBackTransaction(createDatabase(client), fn)

  describe("consume", () => {
    test("consumes a bound, claimable link exactly once", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId)
        await connectLinkRepository.bindSession(
          { id: link.id, sessionId: "s1" },
          tx,
        )

        const first = await connectLinkRepository.consume(
          consumeInput(link.id, "s1"),
          tx,
        )
        const second = await connectLinkRepository.consume(
          consumeInput(link.id, "s1"),
          tx,
        )

        expect(first?.consumedAt).toBeTruthy()
        expect(second).toBeUndefined()
      }))

    test.each([
      ["revoked", { revokedAt: PAST }],
      ["expired", { expiresAt: PAST }],
      ["already consumed", { consumedAt: PAST }],
    ])("fails for a %s link", (_name, overrides) =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, {
          ...overrides,
          activeSessionId: "s1",
        })

        await expect(
          connectLinkRepository.consume(consumeInput(link.id, "s1"), tx),
        ).resolves.toBeUndefined()
      }))

    test("fails for a session that is not the bound one", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, {
          activeSessionId: "s1",
        })

        await expect(
          connectLinkRepository.consume(consumeInput(link.id, "other"), tx),
        ).resolves.toBeUndefined()
      }))

    test("of two concurrent commits only one wins", async () => {
      const second = new Client({ connectionString: databaseUrl as string })
      await second.connect()
      const dbA = createDatabase(client)
      const dbB = createDatabase(second)
      const { workspaceId, ownerId } = await seedWorkspace(
        dbA as unknown as DatabaseClient,
      )
      try {
        const link = await seedLink(
          dbA as unknown as DatabaseClient,
          workspaceId,
          {
            activeSessionId: "s1",
          },
        )
        const results = await Promise.all([
          connectLinkRepository.consume(
            consumeInput(link.id, "s1"),
            dbA as unknown as DatabaseClient,
          ),
          connectLinkRepository.consume(
            consumeInput(link.id, "s1"),
            dbB as unknown as DatabaseClient,
          ),
        ])
        expect(results.filter(Boolean)).toHaveLength(1)
      } finally {
        await dbA
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
        await dbA
          .delete(schema.userModel)
          .where(eq(schema.userModel.id, ownerId))
        await second.end()
      }
    })
  })

  describe("bindSession", () => {
    test("binds an unbound link and refuses a second, different session", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId)

        const first = await connectLinkRepository.bindSession(
          { id: link.id, sessionId: "s1" },
          tx,
        )
        const second = await connectLinkRepository.bindSession(
          { id: link.id, sessionId: "s2" },
          tx,
        )

        expect(first?.activeSessionId).toBe("s1")
        expect(second).toBeUndefined()
      }))

    test("release keeps the browser nonce so the returning browser still resolves its link", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, {
          activeSessionId: "s1",
          activeBrowserNonceHash: "hash-1",
        })

        await connectLinkRepository.releaseSession(
          { id: link.id, sessionId: "s1" },
          tx,
        )
        const after = await connectLinkRepository.findById({ id: link.id }, tx)

        expect(after?.activeSessionId).toBeNull()
        expect(after?.activeBrowserNonceHash).toBe("hash-1")
      }))

    test("an expired link cannot be revoked", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, { expiresAt: PAST })

        await expect(
          connectLinkRepository.revoke({ id: link.id, workspaceId }, tx),
        ).resolves.toBeUndefined()
        await expect(
          connectLinkRepository.revokeByIssuerCredential(
            { issuerCredentialId: "account:none" },
            tx,
          ),
        ).resolves.toBe(0)
      }))

    test("never binds a revoked link", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, { revokedAt: PAST })

        await expect(
          connectLinkRepository.bindSession(
            { id: link.id, sessionId: "s1" },
            tx,
          ),
        ).resolves.toBeUndefined()
      }))
  })

  describe("claimDueCallbacks", () => {
    test("two concurrent claimers receive disjoint rows", async () => {
      const dbA = createDatabase(client)
      const { workspaceId, ownerId } = await seedWorkspace(
        dbA as unknown as DatabaseClient,
      )
      try {
        const ids: string[] = []
        for (let i = 0; i < 4; i += 1) {
          const link = await seedLink(
            dbA as unknown as DatabaseClient,
            workspaceId,
            {
              consumedAt: PAST,
              callbackUrl: "https://agency.example/hook",
              callbackNextAttemptAt: PAST,
            },
          )
          ids.push(link.id)
        }

        // Hold the first claimer's row locks open inside a transaction while
        // the second claimer runs, so SKIP LOCKED is what separates them.
        const outcome = await dbA.transaction(async (txA) => {
          const claimedA = await connectLinkRepository.claimDueCallbacks(
            { limit: 2, leaseSeconds: 120 },
            txA as unknown as DatabaseClient,
          )
          const other = new Client({ connectionString: databaseUrl as string })
          await other.connect()
          try {
            const claimedB = await connectLinkRepository.claimDueCallbacks(
              { limit: 2, leaseSeconds: 120 },
              createDatabase(other) as unknown as DatabaseClient,
            )
            return { claimedA, claimedB }
          } finally {
            await other.end()
          }
        })

        const own = (rows: { id: string }[]) =>
          rows.map((row) => row.id).filter((id) => ids.includes(id))
        const a = own(outcome.claimedA)
        const b = own(outcome.claimedB)
        expect(a).toHaveLength(2)
        expect(b).toHaveLength(2)
        expect(new Set([...a, ...b]).size).toBe(4)
      } finally {
        await dbA
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
        await dbA
          .delete(schema.userModel)
          .where(eq(schema.userModel.id, ownerId))
      }
    })
  })

  describe("purgeFinished", () => {
    const aged = async (
      tx: DatabaseClient,
      id: string,
      column: "revokedAt" | "consumedAt",
    ) => {
      await tx.execute(
        sql`UPDATE "ConnectLink" SET ${sql.identifier(column)} = now() - interval '200 days', "resultConnectionId" = COALESCE("resultConnectionId", ${column === "consumedAt" ? "conn-seed" : null}) WHERE "id" = ${id}`,
      )
    }

    test("deletes a revoked link past retention even when a callback URL was set", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, {
          callbackUrl: "https://agency.example/hook",
        })
        await aged(tx, link.id, "revokedAt")

        const purged = await connectLinkRepository.purgeFinished(
          { olderThanDays: 90, limit: 500 },
          tx,
        )

        expect(purged).toBeGreaterThanOrEqual(1)
        await expect(
          connectLinkRepository.findById({ id: link.id }, tx),
        ).resolves.toBeUndefined()
      }))

    test("keeps a consumed link whose callback is still owed", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const link = await seedLink(tx, workspaceId, {
          callbackUrl: "https://agency.example/hook",
        })
        await aged(tx, link.id, "consumedAt")

        await connectLinkRepository.purgeFinished(
          { olderThanDays: 90, limit: 500 },
          tx,
        )

        await expect(
          connectLinkRepository.findById({ id: link.id }, tx),
        ).resolves.toMatchObject({ id: link.id })
      }))
  })

  describe("workspace scoping", () => {
    test("findByIdForWorkspace, revoke and listByWorkspace refuse another workspace's link", () =>
      run(async (tx) => {
        const a = await seedWorkspace(tx)
        const b = await seedWorkspace(tx)
        const link = await seedLink(tx, a.workspaceId)

        await expect(
          connectLinkRepository.findByIdForWorkspace(
            { id: link.id, workspaceId: b.workspaceId },
            tx,
          ),
        ).resolves.toBeUndefined()
        await expect(
          connectLinkRepository.revoke(
            { id: link.id, workspaceId: b.workspaceId },
            tx,
          ),
        ).resolves.toBeUndefined()
        await expect(
          connectLinkRepository.listByWorkspace(
            { workspaceId: b.workspaceId, limit: 50 },
            tx,
          ),
        ).resolves.toEqual([])
        await expect(
          connectLinkRepository.findByIdForWorkspace(
            { id: link.id, workspaceId: a.workspaceId },
            tx,
          ),
        ).resolves.toMatchObject({ id: link.id, revokedAt: null })
      }))
  })

  describe("expiry", () => {
    test("recordExpiry queues a callback only when a URL is set, and only once", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const withUrl = await seedLink(tx, workspaceId, {
          expiresAt: PAST,
          callbackUrl: "https://agency.example/hook",
        })
        const withoutUrl = await seedLink(tx, workspaceId, { expiresAt: PAST })

        await expect(
          connectLinkRepository.recordExpiry({ id: withUrl.id }, tx),
        ).resolves.toBe(true)
        await expect(
          connectLinkRepository.recordExpiry({ id: withUrl.id }, tx),
        ).resolves.toBe(false)
        await connectLinkRepository.recordExpiry({ id: withoutUrl.id }, tx)

        const afterUrl = await connectLinkRepository.findById(
          { id: withUrl.id },
          tx,
        )
        const afterNoUrl = await connectLinkRepository.findById(
          { id: withoutUrl.id },
          tx,
        )
        expect(afterUrl?.callbackNextAttemptAt).toBeTruthy()
        expect(afterNoUrl?.callbackNextAttemptAt).toBeNull()
      }))

    test("recordExpiry on a revoked or consumed link changes nothing", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const revoked = await seedLink(tx, workspaceId, {
          expiresAt: PAST,
          revokedAt: PAST,
          callbackUrl: "https://agency.example/hook",
        })
        const consumed = await seedLink(tx, workspaceId, {
          expiresAt: PAST,
          consumedAt: PAST,
          callbackUrl: "https://agency.example/hook",
        })

        await expect(
          connectLinkRepository.recordExpiry({ id: revoked.id }, tx),
        ).resolves.toBe(false)
        await expect(
          connectLinkRepository.recordExpiry({ id: consumed.id }, tx),
        ).resolves.toBe(false)
        const after = await connectLinkRepository.findById(
          { id: revoked.id },
          tx,
        )
        expect(after?.callbackNextAttemptAt).toBeNull()
        expect(after?.expiredRecordedAt).toBeNull()
      }))

    test("listExpiredUnrecorded excludes consumed, revoked and unexpired links", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const due = await seedLink(tx, workspaceId, { expiresAt: PAST })
        const consumed = await seedLink(tx, workspaceId, {
          expiresAt: PAST,
          consumedAt: PAST,
        })
        const revoked = await seedLink(tx, workspaceId, {
          expiresAt: PAST,
          revokedAt: PAST,
        })
        const live = await seedLink(tx, workspaceId)

        const ids = (
          await connectLinkRepository.listExpiredUnrecorded(
            { limit: 100_000 },
            tx,
          )
        ).map((row) => row.id)

        expect(ids).toContain(due.id)
        for (const excluded of [consumed, revoked, live]) {
          expect(ids).not.toContain(excluded.id)
        }
      }))
  })

  describe("revokeByIssuerCredential", () => {
    test("revokes pending links and leaves consumed ones alone", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const credential = `account:test-${Date.now()}-${Math.random()}`
        const pending = await seedLink(tx, workspaceId, {
          issuerCredentialId: credential,
        })
        const consumed = await seedLink(tx, workspaceId, {
          issuerCredentialId: credential,
          consumedAt: PAST,
        })

        await expect(
          connectLinkRepository.revokeByIssuerCredential(
            { issuerCredentialId: credential },
            tx,
          ),
        ).resolves.toBe(1)

        expect(
          (await connectLinkRepository.findById({ id: pending.id }, tx))
            ?.revokedAt,
        ).toBeTruthy()
        expect(
          (await connectLinkRepository.findById({ id: consumed.id }, tx))
            ?.revokedAt,
        ).toBeNull()
      }))
  })

  describe("revokeByIssuerToken / revokeByIssuerUser", () => {
    test("revoke only the matching issuer's live links", () =>
      run(async (tx) => {
        const { workspaceId, ownerId } = await seedWorkspace(tx)
        const [token] = await tx
          .insert(schema.workspaceApiTokenModel)
          .values({
            workspaceId,
            name: "issuer",
            tokenHash: `h-${Date.now()}-${Math.random()}`,
            tokenPrefix: "cbx_ws_test",
            permission: "full",
          } as never)
          .returning({ id: schema.workspaceApiTokenModel.id })
        const byToken = await seedLink(tx, workspaceId, {
          issuerTokenId: token.id,
        })
        const byUser = await seedLink(tx, workspaceId, {
          issuerUserId: ownerId,
        })
        const other = await seedLink(tx, workspaceId)

        await expect(
          connectLinkRepository.revokeByIssuerToken(
            { issuerTokenId: token.id },
            tx,
          ),
        ).resolves.toBe(1)
        await expect(
          connectLinkRepository.revokeByIssuerUser(
            { issuerUserId: ownerId },
            tx,
          ),
        ).resolves.toBe(1)

        for (const [link, revoked] of [
          [byToken, true],
          [byUser, true],
          [other, false],
        ] as const) {
          expect(
            Boolean(
              (await connectLinkRepository.findById({ id: link.id }, tx))
                ?.revokedAt,
            ),
          ).toBe(revoked)
        }
      }))
  })

  describe("revokeByIssuerUserInWorkspace", () => {
    test("revokes the user's live links in that workspace and no other", () =>
      run(async (tx) => {
        const first = await seedWorkspace(tx)
        const second = await seedWorkspace(tx)
        const inFirst = await seedLink(tx, first.workspaceId, {
          issuerUserId: first.ownerId,
        })
        const inSecond = await seedLink(tx, second.workspaceId, {
          issuerUserId: first.ownerId,
        })

        await expect(
          connectLinkRepository.revokeByIssuerUserInWorkspace(
            { issuerUserId: first.ownerId, workspaceId: first.workspaceId },
            tx,
          ),
        ).resolves.toBe(1)

        expect(
          (await connectLinkRepository.findById({ id: inFirst.id }, tx))
            ?.revokedAt,
        ).toBeTruthy()
        expect(
          (await connectLinkRepository.findById({ id: inSecond.id }, tx))
            ?.revokedAt,
        ).toBeNull()
      }))
  })

  describe("expiry already recorded", () => {
    test("a link whose expiry was recorded can no longer be bound or consumed", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        // Not yet past its deadline, but its expiry is already recorded: the
        // expiry callback is owed, so the link must not also complete.
        const link = await seedLink(tx, workspaceId, {
          expiredRecordedAt: new Date(),
        })

        await expect(
          connectLinkRepository.bindSession(
            { id: link.id, sessionId: "s1" },
            tx,
          ),
        ).resolves.toBeUndefined()
        await expect(
          connectLinkRepository.consume(consumeInput(link.id, "s1"), tx),
        ).resolves.toBeUndefined()
      }))
  })

  describe("claimDueCallbacks eligibility", () => {
    test("skips delivered, given-up and URL-less links", () =>
      run(async (tx) => {
        const { workspaceId } = await seedWorkspace(tx)
        const base = {
          consumedAt: PAST,
          callbackNextAttemptAt: PAST,
        }
        const url = "https://agency.example/hook"
        const eligible = await seedLink(tx, workspaceId, {
          ...base,
          callbackUrl: url,
        })
        const delivered = await seedLink(tx, workspaceId, {
          ...base,
          callbackUrl: url,
          callbackDeliveredAt: PAST,
        })
        const gaveUp = await seedLink(tx, workspaceId, {
          ...base,
          callbackUrl: url,
          callbackGaveUpAt: PAST,
        })
        const noUrl = await seedLink(tx, workspaceId, base)

        const claimed = (
          await connectLinkRepository.claimDueCallbacks(
            { limit: 100_000, leaseSeconds: 120 },
            tx,
          )
        ).map((row) => row.id)

        expect(claimed).toContain(eligible.id)
        for (const skipped of [delivered, gaveUp, noUrl]) {
          expect(claimed).not.toContain(skipped.id)
        }
      }))
  })
})
