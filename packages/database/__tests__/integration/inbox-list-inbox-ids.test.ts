// @vitest-environment node

/**
 * The inbox list's `inboxIds` filter, alone and with `channel`, against a real
 * Postgres. One workspace holds two Messenger pages and a WhatsApp number; one
 * contact talks through a page and the number, so a channel and an inbox must
 * be matched on the same contact inbox, never on two different ones. A second
 * workspace holds a look-alike contact. Every test runs in a transaction that
 * is always rolled back.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db:parallel inbox-list-inbox-ids`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import type { ChannelType } from "../../src/partials"
import { relations } from "../../src/relations"
import {
  buildInboxListWhere,
  type InboxListFilters,
} from "../../src/repositories/conversation/inbox-list"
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

const suffix = () => `${Date.now()}-${Math.random()}`

const seedWorkspace = async (tx: DatabaseClient): Promise<string> => {
  const [user] = await tx
    .insert(schema.userModel)
    .values({ email: `ili-${suffix()}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "ili", ownerId: user.id, timezone: "UTC" })
    .returning({ id: schema.workspaceModel.id })
  return workspace.id
}

const seedInbox = async (
  tx: DatabaseClient,
  workspaceId: string,
  channel: ChannelType,
): Promise<string> => {
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({ name: "ili", channel, sourceId: `ili-${suffix()}`, workspaceId })
    .returning({ id: schema.inboxModel.id })
  return inbox.id
}

/** A contact with one conversation, talking through these inboxes. */
const seedContact = async (
  tx: DatabaseClient,
  workspaceId: string,
  inboxes: readonly { id: string; channel: ChannelType }[],
): Promise<string> => {
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId })
    .returning({ id: schema.contactModel.id })
  for (const inbox of inboxes) {
    await tx.insert(schema.contactInboxModel).values({
      originalContactId: contact.id,
      contactId: contact.id,
      inboxId: inbox.id,
      channel: inbox.channel,
      source: inbox.channel,
      sourceId: `ili-${suffix()}`,
    })
  }
  await tx
    .insert(schema.conversationModel)
    .values({ workspaceId, contactId: contact.id })
  return contact.id
}

const listedContacts = async (
  tx: DatabaseClient,
  workspaceId: string,
  filters: InboxListFilters,
): Promise<string[]> => {
  const rows = await tx.query.conversationModel.findMany({
    where: buildInboxListWhere(workspaceId, filters, null, {
      includeEmailAndPhone: true,
    }),
    columns: { contactId: true },
  })
  return rows.map((row) => row.contactId).sort()
}

describe.skipIf(!databaseUrl)("inbox list inboxIds against Postgres", () => {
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

  const seed = async (tx: DatabaseClient) => {
    const workspaceId = await seedWorkspace(tx)
    const pageA = {
      id: await seedInbox(tx, workspaceId, "messenger"),
      channel: "messenger" as const,
    }
    const pageB = {
      id: await seedInbox(tx, workspaceId, "messenger"),
      channel: "messenger" as const,
    }
    const number = {
      id: await seedInbox(tx, workspaceId, "whatsapp"),
      channel: "whatsapp" as const,
    }
    const onA = await seedContact(tx, workspaceId, [pageA])
    const onB = await seedContact(tx, workspaceId, [pageB])
    const onNumber = await seedContact(tx, workspaceId, [number])
    const onAAndNumber = await seedContact(tx, workspaceId, [pageA, number])

    const otherWorkspaceId = await seedWorkspace(tx)
    const otherPage = {
      id: await seedInbox(tx, otherWorkspaceId, "messenger"),
      channel: "messenger" as const,
    }
    await seedContact(tx, otherWorkspaceId, [otherPage])

    return {
      workspaceId,
      pageA,
      number,
      otherPage,
      contacts: { onA, onB, onNumber, onAAndNumber },
    }
  }

  test("one inbox lists every contact that talks through it", () =>
    run(async (tx) => {
      const { workspaceId, pageA, contacts } = await seed(tx)
      expect(
        await listedContacts(tx, workspaceId, { inboxIds: [pageA.id] }),
      ).toEqual([contacts.onA, contacts.onAAndNumber].sort())
    }))

  test("several inboxes list a contact once, whichever of them it talks through", () =>
    run(async (tx) => {
      const { workspaceId, pageA, number, contacts } = await seed(tx)
      expect(
        await listedContacts(tx, workspaceId, {
          inboxIds: [pageA.id, number.id],
        }),
      ).toEqual([contacts.onA, contacts.onNumber, contacts.onAAndNumber].sort())
    }))

  test("a channel and an inbox are matched on the same contact inbox", () =>
    run(async (tx) => {
      const { workspaceId, pageA, number, contacts } = await seed(tx)
      // The contact on page A and the number has each on a different row.
      expect(
        await listedContacts(tx, workspaceId, {
          channel: "whatsapp",
          inboxIds: [pageA.id],
        }),
      ).toEqual([])
      expect(
        await listedContacts(tx, workspaceId, {
          channel: "messenger",
          inboxIds: [pageA.id, number.id],
        }),
      ).toEqual([contacts.onA, contacts.onAAndNumber].sort())
    }))

  test("an inbox of another workspace lists nothing", () =>
    run(async (tx) => {
      const { workspaceId, otherPage } = await seed(tx)
      expect(
        await listedContacts(tx, workspaceId, { inboxIds: [otherPage.id] }),
      ).toEqual([])
    }))
})
