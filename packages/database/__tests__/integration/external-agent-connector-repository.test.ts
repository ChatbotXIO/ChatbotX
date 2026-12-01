// @vitest-environment node

/**
 * `externalAgentConnectorRepository` against a real Postgres: the two partial
 * unique indexes, the compare-and-set transitions and the workspace / inbox
 * cascade. Needs the `external_agent_connector` migration applied.
 *
 * Every test seeds its own fixture inside a transaction that is always rolled
 * back. A statement that must fail runs in a nested transaction (savepoint) so
 * the outer transaction stays usable.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import type { TokenHash } from "../../src/partials/workspace-api-token"
import { relations } from "../../src/relations"
import { externalAgentConnectorRepository as repository } from "../../src/repositories/external-agent-connector"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const UNIQUE_VIOLATION = "23505"
const PROVIDER = "metaBusinessAgent"

/** Thrown at the end of a fixture transaction so it never commits. */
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

type Fixture = {
  workspaceId: string
  inboxId: string
  otherInboxId: string
}

let sequence = 0
const nextHash = (): TokenHash =>
  `hash-${Date.now()}-${++sequence}` as TokenHash

const seedFixture = async (tx: DatabaseClient): Promise<Fixture> => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `eac-${Date.now()}-${++sequence}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "eac", ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  const inboxes = await tx
    .insert(schema.inboxModel)
    .values(
      ["a", "b"].map((suffix) => ({
        name: `eac-inbox-${suffix}`,
        channel: "whatsapp" as const,
        sourceId: `eac-phone-${suffix}`,
        workspaceId: workspace.id,
      })),
    )
    .returning({ id: schema.inboxModel.id })
  return {
    workspaceId: workspace.id,
    inboxId: inboxes[0].id,
    otherInboxId: inboxes[1].id,
  }
}

const insertPending = (tx: DatabaseClient, fixture: Fixture, inboxId: string) =>
  repository.insertPending(
    {
      workspaceId: fixture.workspaceId,
      inboxId,
      provider: PROVIDER,
      dataScopes: ["catalog"],
      tokenHash: nextHash(),
      tokenPrefix: "cbx_agt_abcd",
    },
    tx,
  )

const rejects = async (
  tx: DatabaseClient,
  fn: (tx: DatabaseClient) => Promise<unknown>,
) => {
  await expect(
    tx.transaction(async (nested) => fn(nested)),
  ).rejects.toMatchObject({ cause: { code: UNIQUE_VIOLATION } })
}

describe.skipIf(!databaseUrl)(
  "externalAgentConnectorRepository against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (fn: (tx: DatabaseClient, fixture: Fixture) => Promise<void>) =>
      withRolledBackTransaction(createDatabase(client), async (tx) => {
        await fn(tx, await seedFixture(tx))
      })

    test("insertPending writes status, revision and scopes explicitly", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)

        expect(row).toMatchObject({
          status: "pending",
          attemptRevision: 0,
          dataScopes: ["catalog"],
          externalConnectorId: null,
          provider: PROVIDER,
        })
      }))

    test("a second connector for the same (provider, inbox) violates the partial unique index", () =>
      run(async (tx, fixture) => {
        await insertPending(tx, fixture, fixture.inboxId)

        await rejects(tx, (nested) =>
          insertPending(nested, fixture, fixture.inboxId),
        )
        // Another inbox of the same workspace is a different key.
        await expect(
          insertPending(tx, fixture, fixture.otherInboxId),
        ).resolves.toMatchObject({ status: "pending" })
      }))

    test("a workspace-level connector (no inbox) is unique per (provider, workspace)", () =>
      run(async (tx, fixture) => {
        const insertWorkspaceLevel = (db: DatabaseClient) =>
          db.insert(schema.externalAgentConnectorModel).values({
            workspaceId: fixture.workspaceId,
            inboxId: null,
            provider: PROVIDER,
            dataScopes: ["catalog"],
            tokenHash: nextHash(),
            tokenPrefix: "cbx_agt_abcd",
            status: "pending",
            attemptRevision: 0,
          })

        await insertWorkspaceLevel(tx)
        await rejects(tx, insertWorkspaceLevel)
        // The inbox-level index does not see a NULL inbox: an inbox row coexists.
        await expect(
          insertPending(tx, fixture, fixture.inboxId),
        ).resolves.toMatchObject({ status: "pending" })
      }))

    test("token hash is unique", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)

        await rejects(tx, (nested) =>
          repository.insertPending(
            {
              workspaceId: fixture.workspaceId,
              inboxId: fixture.otherInboxId,
              provider: PROVIDER,
              dataScopes: ["catalog"],
              tokenHash: row.tokenHash as TokenHash,
              tokenPrefix: "cbx_agt_abcd",
            },
            nested,
          ),
        )
      }))

    test("findByInbox is scoped to the workspace", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)
        const input = {
          workspaceId: fixture.workspaceId,
          inboxId: fixture.inboxId,
          provider: PROVIDER,
        } as const

        expect((await repository.findByInbox(input, tx))?.id).toBe(row.id)
        expect(
          await repository.findByInbox({ ...input, workspaceId: "1" }, tx),
        ).toBeNull()
        expect(
          await repository.findByInbox(
            { ...input, inboxId: fixture.otherInboxId },
            tx,
          ),
        ).toBeNull()
      }))

    test("findActiveByTokenHash only returns an active connector", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)
        const hash = row.tokenHash as TokenHash

        expect(await repository.findActiveByTokenHash(hash, tx)).toBeNull()

        await repository.transition(
          { from: row, patch: { status: "active", connectedAt: new Date() } },
          tx,
        )
        expect((await repository.findActiveByTokenHash(hash, tx))?.id).toBe(
          row.id,
        )

        await repository.transition(
          {
            from: { id: row.id, status: "active", attemptRevision: 0 },
            patch: { status: "revoking", attemptRevision: 1 },
          },
          tx,
        )
        expect(await repository.findActiveByTokenHash(hash, tx)).toBeNull()
      }))

    test("findActiveByTokenHash refuses a connector whose inbox is disconnected, and keeps a workspace-level one", () =>
      run(async (tx, fixture) => {
        const activate = async (inboxId: string | null) => {
          const [row] = await tx
            .insert(schema.externalAgentConnectorModel)
            .values({
              workspaceId: fixture.workspaceId,
              inboxId,
              provider: PROVIDER,
              dataScopes: ["catalog"],
              tokenHash: nextHash(),
              tokenPrefix: "cbx_agt_abcd",
              status: "active",
              attemptRevision: 0,
            })
            .returning()
          return row.tokenHash as TokenHash
        }
        const inboxHash = await activate(fixture.inboxId)
        const workspaceHash = await activate(null)

        expect(
          await repository.findActiveByTokenHash(inboxHash, tx),
        ).not.toBeNull()

        await tx
          .update(schema.inboxModel)
          .set({ status: "disconnected" })
          .where(eq(schema.inboxModel.id, fixture.inboxId))

        expect(await repository.findActiveByTokenHash(inboxHash, tx)).toBeNull()
        expect(
          await repository.findActiveByTokenHash(workspaceHash, tx),
        ).not.toBeNull()
      }))

    test("deleteByInbox removes every connector of that inbox only", () =>
      run(async (tx, fixture) => {
        const gone = await insertPending(tx, fixture, fixture.inboxId)
        const kept = await insertPending(tx, fixture, fixture.otherInboxId)

        await repository.deleteByInbox(fixture.inboxId, tx)

        expect(await repository.findById(gone.id, tx)).toBeNull()
        expect((await repository.findById(kept.id, tx))?.id).toBe(kept.id)
      }))

    test("transition applies the patch to the winner and returns 0 rows to the loser", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)

        const winner = await repository.transition(
          {
            from: row,
            patch: {
              status: "failed",
              attemptRevision: 1,
              lastErrorCode: "nameTaken",
              lastFailedAt: new Date(),
            },
          },
          tx,
        )
        const loser = await repository.transition(
          { from: row, patch: { status: "active", attemptRevision: 1 } },
          tx,
        )

        expect(winner).toMatchObject({
          status: "failed",
          attemptRevision: 1,
          lastErrorCode: "nameTaken",
        })
        expect(loser).toBeNull()
        const stored = await tx.query.externalAgentConnectorModel.findFirst({
          where: { id: row.id },
        })
        expect(stored?.status).toBe("failed")
      }))

    test("transition rejects a stale revision even when the status matches", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)
        await repository.transition(
          { from: row, patch: { status: "pending", attemptRevision: 1 } },
          tx,
        )

        const stale = await repository.transition(
          { from: row, patch: { status: "active" } },
          tx,
        )

        expect(stale).toBeNull()
      }))

    test("transition keeps fields the patch leaves undefined", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)
        await repository.transition(
          {
            from: row,
            patch: { status: "pending", externalConnectorId: "remote-1" },
          },
          tx,
        )

        const next = await repository.transition(
          { from: row, patch: { status: "active" } },
          tx,
        )

        expect(next).toMatchObject({
          status: "active",
          externalConnectorId: "remote-1",
        })
      }))

    test("deleteAtVersion deletes only at the expected version", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)

        expect(
          await repository.deleteAtVersion({ ...row, attemptRevision: 9 }, tx),
        ).toBe(false)
        expect(await repository.deleteAtVersion(row, tx)).toBe(true)
        expect(await repository.deleteAtVersion(row, tx)).toBe(false)
      }))

    test("findById returns the row by primary key and null once deleted", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)

        expect((await repository.findById(row.id, tx))?.id).toBe(row.id)

        await repository.deleteAtVersion(row, tx)

        expect(await repository.findById(row.id, tx)).toBeNull()
      }))

    test("deleting the inbox cascades to its connector", () =>
      run(async (tx, fixture) => {
        const row = await insertPending(tx, fixture, fixture.inboxId)
        const kept = await insertPending(tx, fixture, fixture.otherInboxId)

        await tx
          .delete(schema.inboxModel)
          .where(eq(schema.inboxModel.id, fixture.inboxId))

        const remaining = await tx.query.externalAgentConnectorModel.findMany({
          where: { workspaceId: fixture.workspaceId },
        })
        expect(remaining.map((r) => r.id)).toEqual([kept.id])
        expect(remaining.some((r) => r.id === row.id)).toBe(false)
      }))

    test("deleting the workspace cascades to its connectors", () =>
      run(async (tx, fixture) => {
        await insertPending(tx, fixture, fixture.inboxId)

        await tx
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, fixture.workspaceId))

        const remaining = await tx.query.externalAgentConnectorModel.findMany({
          where: { workspaceId: fixture.workspaceId },
        })
        expect(remaining).toEqual([])
      }))
  },
)
