// @vitest-environment node

/**
 * Real-SQL checks for the attribution fact cleanups: contact deletion removes
 * only the given contacts' facts of the given workspace, and the workspace
 * purge drains a workspace's facts in bounded batches. The table has no
 * foreign keys, so the facts need no parent rows. Runs only against an
 * explicitly configured local database after the approved migrations.
 */

import { inArray } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { advertisingAttributionFactRepository } from "../../src/repositories/advertising-attribution-fact"
import {
  PARTITIONED_WORKSPACE_TABLES,
  workspacePurgeRepository,
} from "../../src/repositories/workspace-purge"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("advertising attribution fact repository", () => {
  let client: Client
  const database = () => drizzle({ client, relations, schema })

  // Ids far above any seeded row, unique per run.
  const base = BigInt(9_000_000_000_000) + BigInt(Date.now()) * BigInt(1000)
  const ownWorkspace = String(base)
  const otherWorkspace = String(base + BigInt(1))
  const contactA = String(base + BigInt(2))
  const contactB = String(base + BigInt(3))

  const insertFact = async (workspaceId: string, contactId: string) => {
    await database()
      .insert(schema.advertisingAttributionFactModel)
      .values({
        workspaceId,
        outcomeType: "conversationStarted",
        outcomeKey: `${contactId}-${Math.random()}`,
        attributionVersion: "test",
        outcomeOccurredAt: new Date(),
        contactId,
        channel: "messenger",
        state: "organic",
        revision: "1",
        computedAt: new Date(),
      })
  }

  const contactsOf = async (workspaceId: string) =>
    (
      await database()
        .select({ contactId: schema.advertisingAttributionFactModel.contactId })
        .from(schema.advertisingAttributionFactModel)
        .where(
          inArray(schema.advertisingAttributionFactModel.workspaceId, [
            workspaceId,
          ]),
        )
    )
      .map((row) => row.contactId)
      .sort()

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
  })

  afterEach(async () => {
    await database()
      .delete(schema.advertisingAttributionFactModel)
      .where(
        inArray(schema.advertisingAttributionFactModel.workspaceId, [
          ownWorkspace,
          otherWorkspace,
        ]),
      )
  })

  afterAll(async () => {
    await client.end()
  })

  test("removes only the given contacts' facts in the workspace", async () => {
    await insertFact(ownWorkspace, contactA)
    await insertFact(ownWorkspace, contactA)
    await insertFact(ownWorkspace, contactB)
    await insertFact(otherWorkspace, contactA)

    const deleted =
      await advertisingAttributionFactRepository.deleteByContactIds(
        { contactIds: [contactA, contactA], workspaceId: ownWorkspace },
        database(),
      )

    expect(deleted).toBe(2)
    expect(await contactsOf(ownWorkspace)).toEqual([contactB])
    expect(await contactsOf(otherWorkspace)).toEqual([contactA])
  })

  test("no ids is a no-op", async () => {
    await insertFact(ownWorkspace, contactA)

    expect(
      await advertisingAttributionFactRepository.deleteByContactIds(
        { contactIds: [], workspaceId: ownWorkspace },
        database(),
      ),
    ).toBe(0)
    expect(await contactsOf(ownWorkspace)).toEqual([contactA])
  })

  test("the workspace purge drains a workspace's facts in batches and leaves another workspace", async () => {
    const spec = PARTITIONED_WORKSPACE_TABLES.find(
      (entry) => entry.table === "AdvertisingAttributionFact",
    )
    if (!spec) {
      throw new Error("AdvertisingAttributionFact is not in the purge registry")
    }
    for (let index = 0; index < 5; index++) {
      await insertFact(ownWorkspace, contactA)
    }
    await insertFact(otherWorkspace, contactA)

    const batch = 2
    let drained = 0
    for (let deleted = batch; deleted === batch; ) {
      deleted = await workspacePurgeRepository.deletePartitionedBatch(
        spec,
        ownWorkspace,
        batch,
        database(),
      )
      expect(deleted).toBeLessThanOrEqual(batch)
      drained += deleted
    }

    expect(drained).toBe(5)
    expect(
      await workspacePurgeRepository.hasPartitionedWorkspaceRows(
        spec,
        ownWorkspace,
        database(),
      ),
    ).toBe(false)
    expect(await contactsOf(otherWorkspace)).toEqual([contactA])
  })
})
