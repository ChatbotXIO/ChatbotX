// @vitest-environment node

/**
 * `Contact.tagsChangedAt` against a real Postgres: the shared stamp helper and
 * the database-layer `ContactToTag` writers (`contactRepository.linkTags`,
 * `tagChannelRepository.upsertLabelMapping` / `deleteContactTagsForContacts`).
 * The business-layer writers are covered by
 * `packages/business/__tests__/integration/contact-tags-changed-writers.test.ts`.
 * The fixture is committed and deleted again in `afterAll` (workspace deletion
 * cascades to contact, tag and inbox).
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { relations } from "../../src/relations"
import { contactRepository } from "../../src/repositories/contact/repository"
import { markContactTagsChanged } from "../../src/repositories/contact/tags-changed"
import { tagChannelRepository } from "../../src/repositories/tag-channel/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const FUTURE = new Date("2099-01-01T00:00:00.000Z")

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

describe.skipIf(!databaseUrl)(
  "Contact.tagsChangedAt writers against Postgres",
  () => {
    let clientA: Client
    let clientB: Client
    let dbA: ReturnType<typeof createDatabase>
    let workspaceId: string
    let ownerId: string
    let inboxId: string

    const newContact = async (
      values: Partial<typeof schema.contactModel.$inferInsert> = {},
    ): Promise<string> => {
      const [contact] = await dbA
        .insert(schema.contactModel)
        .values({ workspaceId, ...values })
        .returning({ id: schema.contactModel.id })
      return contact.id
    }

    const newTag = async (): Promise<string> => {
      const [tag] = await dbA
        .insert(schema.tagModel)
        .values({ workspaceId, name: `tag-${Math.random()}` })
        .returning({ id: schema.tagModel.id })
      return tag.id
    }

    const link = async (contactId: string, tagId: string): Promise<void> => {
      await dbA.insert(schema.contactsToTagsModel).values({ contactId, tagId })
    }

    const stampOf = async (id: string): Promise<Date | null> => {
      const row = await dbA.query.contactModel.findFirst({
        where: { id },
        columns: { tagsChangedAt: true },
      })
      return row?.tagsChangedAt ?? null
    }

    beforeAll(async () => {
      clientA = new Client({ connectionString: databaseUrl as string })
      clientB = new Client({ connectionString: databaseUrl as string })
      await Promise.all([clientA.connect(), clientB.connect()])
      dbA = createDatabase(clientA)
      const [owner] = await dbA
        .insert(schema.userModel)
        .values({
          email: `ctc-owner-${Date.now()}-${Math.random()}@example.test`,
        })
        .returning({ id: schema.userModel.id })
      ownerId = owner.id
      const [workspace] = await dbA
        .insert(schema.workspaceModel)
        .values({ name: "ctc-a", ownerId })
        .returning({ id: schema.workspaceModel.id })
      workspaceId = workspace.id
      const [inbox] = await dbA
        .insert(schema.inboxModel)
        .values({
          channel: "instagram",
          name: "ctc-inbox",
          sourceId: `ctc-${Date.now()}-${Math.random()}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      inboxId = inbox.id
    })

    afterAll(async () => {
      await dbA
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await dbA.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
      await Promise.all([clientA.end(), clientB.end()])
    })

    describe("markContactTagsChanged", () => {
      test("sets the stamp of a never tagged contact and leaves other contacts alone", async () => {
        const changed = await newContact()
        const untouched = await newContact()
        const before = Date.now()

        await markContactTagsChanged([changed], dbA)

        expect((await stampOf(changed))?.getTime()).toBeGreaterThanOrEqual(
          before - 2000,
        )
        expect(await stampOf(untouched)).toBeNull()
      })

      test("advances an older stamp and never moves a later one back", async () => {
        const older = await newContact({
          tagsChangedAt: new Date("2020-01-01T00:00:00.000Z"),
        })
        const later = await newContact({ tagsChangedAt: FUTURE })

        await markContactTagsChanged([older, later], dbA)

        expect((await stampOf(older))?.getTime()).toBeGreaterThan(
          new Date("2020-01-01T00:00:00.000Z").getTime(),
        )
        expect((await stampOf(later))?.getTime()).toBe(FUTURE.getTime())
      })

      test("accepts duplicate ids and an empty list", async () => {
        const id = await newContact()

        await markContactTagsChanged([id, id, id], dbA)
        await markContactTagsChanged([], dbA)

        expect(await stampOf(id)).not.toBeNull()
      })

      test("rolls back with the caller's transaction", async () => {
        const id = await newContact()

        await expect(
          dbA.transaction(async (tx) => {
            await markContactTagsChanged([id], tx)
            throw new Error("rollback")
          }),
        ).rejects.toThrow("rollback")

        expect(await stampOf(id)).toBeNull()
      })

      test("locks the contacts in id order, so a batch blocked on the first id holds no later one", async () => {
        const created: string[] = []
        for (let i = 0; i < 20; i += 1) {
          created.push(await newContact())
        }
        const ids = created.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
        const smallest = ids[0]
        const largest = ids.at(-1) as string
        const clientC = new Client({ connectionString: databaseUrl as string })
        await clientC.connect()
        const { rows } = await clientA.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        )
        const batchPid = rows[0].pid

        // Another transaction holds the smallest id, so the batch must wait.
        await clientB.query("BEGIN")
        await clientB.query(
          'SELECT "id" FROM "Contact" WHERE "id" = $1 FOR NO KEY UPDATE',
          [smallest],
        )
        try {
          const batch = dbA.transaction((tx) => markContactTagsChanged(ids, tx))
          // Wait for the batch's backend to report a lock wait (no fixed delay).
          for (let attempt = 0; attempt < 200; attempt += 1) {
            const waiting = await clientC.query(
              "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
              [batchPid],
            )
            if (waiting.rowCount === 1) {
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
          const state = await clientC.query(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
            [batchPid],
          )
          expect(state.rows[0]?.wait_event_type).toBe("Lock")

          // The batch locked nothing past the id it waits on: the largest id
          // is still free, so NOWAIT succeeds instead of raising 55P03.
          await clientC.query("BEGIN")
          await clientC.query(
            'SELECT "id" FROM "Contact" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT',
            [largest],
          )
          await clientC.query("ROLLBACK")

          await clientB.query("COMMIT")
          await batch
        } finally {
          await clientB.query("ROLLBACK").catch(() => undefined)
          await clientC.end()
        }

        for (const id of ids) {
          expect(await stampOf(id)).not.toBeNull()
        }
      })
    })

    describe("contactRepository.linkTags", () => {
      test("stamps the contacts that gained a tag, not those already tagged", async () => {
        const tagId = await newTag()
        const fresh = await newContact()
        const alreadyTagged = await newContact()
        await link(alreadyTagged, tagId)

        const result = await contactRepository.linkTags(
          {
            workspaceId,
            pairs: [
              { contactId: fresh, tagId },
              { contactId: alreadyTagged, tagId },
            ],
          },
          dbA,
        )

        expect(result.contactIds).toEqual([fresh])
        expect(await stampOf(fresh)).not.toBeNull()
        expect(await stampOf(alreadyTagged)).toBeNull()
      })

      test("does not stamp a contact whose pair was filtered out", async () => {
        const [otherWorkspace] = await dbA
          .insert(schema.workspaceModel)
          .values({ name: "ctc-other", ownerId })
          .returning({ id: schema.workspaceModel.id })
        try {
          const tagId = await newTag()
          const [foreign] = await dbA
            .insert(schema.contactModel)
            .values({ workspaceId: otherWorkspace.id })
            .returning({ id: schema.contactModel.id })

          const result = await contactRepository.linkTags(
            { workspaceId, pairs: [{ contactId: foreign.id, tagId }] },
            dbA,
          )

          expect(result.linked).toBe(0)
          expect(await stampOf(foreign.id)).toBeNull()
        } finally {
          await dbA
            .delete(schema.workspaceModel)
            .where(eq(schema.workspaceModel.id, otherWorkspace.id))
        }
      })
    })

    describe("tagChannelRepository", () => {
      test("upsertLabelMapping stamps a new link and not a repeated one", async () => {
        const contactId = await newContact()
        const [contactInbox] = await dbA
          .insert(schema.contactInboxModel)
          .values({
            channel: "instagram",
            contactId,
            inboxId,
            originalContactId: contactId,
            source: "instagram",
            sourceId: `ctc-ci-${Math.random()}`,
          })
          .returning({ id: schema.contactInboxModel.id })
        const input = {
          workspaceId,
          channelType: "instagram",
          integrationId: inboxId,
          label: { externalLabelId: "label-1", name: `label-${Math.random()}` },
          contactInbox: { id: contactInbox.id, contactId },
        }

        expect(await tagChannelRepository.upsertLabelMapping(input, dbA)).toBe(
          true,
        )
        const first = await stampOf(contactId)
        expect(first).not.toBeNull()
        await dbA
          .update(schema.contactModel)
          .set({ tagsChangedAt: null })
          .where(eq(schema.contactModel.id, contactId))

        expect(await tagChannelRepository.upsertLabelMapping(input, dbA)).toBe(
          false,
        )
        expect(await stampOf(contactId)).toBeNull()
      })

      test("deleteContactTagsForContacts stamps only the contacts it unlinked", async () => {
        const tagId = await newTag()
        const tagged = await newContact()
        const notTagged = await newContact()
        await link(tagged, tagId)

        const removed = await tagChannelRepository.deleteContactTagsForContacts(
          { tagId, contactIds: [tagged, notTagged] },
          dbA,
        )

        expect(removed).toEqual([tagged])
        expect(await stampOf(tagged)).not.toBeNull()
        expect(await stampOf(notTagged)).toBeNull()
      })
    })
  },
)
