// @vitest-environment node

/**
 * Real-SQL semantics of the contact identifier filters (WhatsApp ID, BSUID,
 * PSID, ...) and the Contact ID filter: positive operators are an EXISTS over
 * ContactInbox, negative ones its exact complement, a BSUID-keyed row never
 * counts as a WhatsApp ID, workspaces never leak into each other, and an id
 * that only survives in `sourceIdentityHistory` does not match.
 *
 * Skipped unless `DATABASE_URL` points at a reachable, migrated database; run
 * it with `pnpm --filter @chatbotx.io/database test:db`.
 */

import { and, eq, inArray, type SQL } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { applyContactFilter } from "../../src/queries/contact-filter"
import { relations } from "../../src/relations"
import { relationsFilterToSQL } from "../../src/relations-filter"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const WA_PHONE = "84911111111"
const WA_PHONE_SECOND_INBOX = "84922222222"
const BSUID_WITH_PHONE = "US.AAA"
const BSUID_KEYED = "US.BBB"
const ROTATED_AWAY_PHONE = "84900000000"
const PSID = "psid-1"

type Fixture = {
  /** Indexes: 0 two WhatsApp inboxes, 1 BSUID-keyed, 2 messenger, 3 no channel, 4 rotated phone. */
  contacts: string[]
  foreignContact: string
  foreignWorkspaceId: string
  userIds: string[]
  workspaceId: string
}

describe.skipIf(!databaseUrl)("contact identifier filters (real SQL)", () => {
  let client: Client
  let fixture: Fixture

  const database = () => drizzle({ client, relations, schema })

  const matching = async (
    condition: Record<string, unknown>,
    scope: SQL = eq(schema.contactModel.workspaceId, fixture.workspaceId),
  ): Promise<string[]> => {
    const where = relationsFilterToSQL(
      schema.contactModel,
      applyContactFilter(
        { conditions: [condition], operator: "and" },
        fixture.workspaceId,
      ) as never,
    )
    if (!where) {
      throw new Error("Expected the filter to render a predicate")
    }
    const rows = await database()
      .select({ id: schema.contactModel.id })
      .from(schema.contactModel)
      .where(and(scope, where))
    return rows.map((row) => row.id).sort()
  }

  const ids = (...indexes: number[]) =>
    indexes.map((index) => fixture.contacts[index]).sort()

  // Built once: every test only reads it.
  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    const db = database()
    const suffix = `${Date.now()}-${Math.random()}`
    const makeWorkspace = async (label: string) => {
      const [user] = await db
        .insert(schema.userModel)
        .values({ email: `identifier-filter-${label}-${suffix}@example.test` })
        .returning({ id: schema.userModel.id })
      const [workspace] = await db
        .insert(schema.workspaceModel)
        .values({
          name: `identifier-filter-${label}-${suffix}`,
          ownerId: user.id,
        })
        .returning({ id: schema.workspaceModel.id })
      return { userId: user.id, workspaceId: workspace.id }
    }
    const makeInbox = async (
      workspaceId: string,
      channel: string,
      label: string,
    ) => {
      const [inbox] = await db
        .insert(schema.inboxModel)
        .values({
          channel,
          name: label,
          sourceId: `${label}-${suffix}`,
          workspaceId,
        })
        .returning({ id: schema.inboxModel.id })
      return inbox.id
    }
    const makeContact = async (workspaceId: string) => {
      const [contact] = await db
        .insert(schema.contactModel)
        .values({ workspaceId })
        .returning({ id: schema.contactModel.id })
      return contact.id
    }
    const link = (
      contactId: string,
      inboxId: string,
      channel: string,
      identity: Partial<typeof schema.contactInboxModel.$inferInsert> & {
        sourceId: string
      },
    ) =>
      db.insert(schema.contactInboxModel).values({
        channel,
        contactId,
        inboxId,
        originalContactId: contactId,
        source: channel,
        ...identity,
      })

    const own = await makeWorkspace("own")
    const foreign = await makeWorkspace("foreign")
    // One pg Client runs one query at a time, so create these sequentially.
    const waOne = await makeInbox(own.workspaceId, "whatsapp", "wa-one")
    const waTwo = await makeInbox(own.workspaceId, "whatsapp", "wa-two")
    const messenger = await makeInbox(own.workspaceId, "messenger", "messenger")
    const foreignWa = await makeInbox(
      foreign.workspaceId,
      "whatsapp",
      "wa-foreign",
    )
    const foreignMessenger = await makeInbox(
      foreign.workspaceId,
      "messenger",
      "messenger-foreign",
    )
    const contacts = [
      await makeContact(own.workspaceId),
      await makeContact(own.workspaceId),
      await makeContact(own.workspaceId),
      await makeContact(own.workspaceId),
      await makeContact(own.workspaceId),
    ]
    const foreignContact = await makeContact(foreign.workspaceId)
    const [c0, c1, c2, , c4] = contacts as [
      string,
      string,
      string,
      string,
      string,
    ]

    await link(c0, waOne, "whatsapp", {
      sourceId: WA_PHONE,
      sourceUserId: BSUID_WITH_PHONE,
    })
    await link(c0, waTwo, "whatsapp", { sourceId: WA_PHONE_SECOND_INBOX })
    await link(c1, waOne, "whatsapp", {
      sourceId: BSUID_KEYED,
      sourceUserId: BSUID_KEYED,
    })
    await link(c2, messenger, "messenger", { sourceId: PSID })
    await link(c4, waOne, "whatsapp", {
      sourceId: "84933333333",
      sourceIdentityHistory: [
        {
          changedAt: "2026-01-01T00:00:00.000Z",
          reason: "phoneChanged",
          sourceId: ROTATED_AWAY_PHONE,
          sourceParentUserId: null,
          sourceUserId: null,
        },
      ],
    })
    // The same ids in another workspace must never match this workspace.
    await link(foreignContact, foreignWa, "whatsapp", {
      sourceId: WA_PHONE,
      sourceUserId: BSUID_WITH_PHONE,
    })
    await link(foreignContact, foreignMessenger, "messenger", {
      sourceId: PSID,
    })

    fixture = {
      contacts,
      foreignContact,
      foreignWorkspaceId: foreign.workspaceId,
      userIds: [own.userId, foreign.userId],
      workspaceId: own.workspaceId,
    }
  })

  afterAll(async () => {
    if (fixture) {
      const db = database()
      for (const workspaceId of [
        fixture.workspaceId,
        fixture.foreignWorkspaceId,
      ]) {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
      }
      for (const userId of fixture.userIds) {
        await db.delete(schema.userModel).where(eq(schema.userModel.id, userId))
      }
    }
    await client?.end()
  })

  test("matches a contact by any of its WhatsApp inboxes, formatted as typed", async () => {
    expect(
      await matching({
        field: "whatsappId",
        operator: "eq",
        value: "+84 911 111 111",
      }),
    ).toEqual(ids(0))
    expect(
      await matching({
        field: "whatsappId",
        operator: "in",
        value: [WA_PHONE_SECOND_INBOX, "84933333333"],
      }),
    ).toEqual(ids(0, 4))
  })

  test("a BSUID-keyed row matches the BSUID but not the WhatsApp ID", async () => {
    expect(
      await matching({
        field: "whatsappBsuid",
        operator: "eq",
        value: BSUID_KEYED,
      }),
    ).toEqual(ids(1))
    expect(
      await matching({
        field: "whatsappId",
        operator: "eq",
        value: BSUID_KEYED,
      }),
    ).toEqual([])
    expect(
      await matching({
        field: "whatsappBsuid",
        operator: "eq",
        value: BSUID_WITH_PHONE,
      }),
    ).toEqual(ids(0))
  })

  test("negative operators and isEmpty are exact complements and include contacts without the channel", async () => {
    expect(
      await matching({ field: "whatsappId", operator: "ne", value: WA_PHONE }),
    ).toEqual(ids(1, 2, 3, 4))
    expect(
      await matching({
        field: "whatsappId",
        operator: "notIn",
        value: [WA_PHONE],
      }),
    ).toEqual(ids(1, 2, 3, 4))
    // The BSUID-keyed contact has no WhatsApp ID, so it is "empty" too.
    expect(
      await matching({ field: "whatsappId", operator: "isEmpty" }),
    ).toEqual(ids(1, 2, 3))
    expect(
      await matching({ field: "whatsappId", operator: "isNotEmpty" }),
    ).toEqual(ids(0, 4))
    expect(
      await matching({ field: "whatsappBsuid", operator: "isEmpty" }),
    ).toEqual(ids(2, 3, 4))
  })

  test("never matches the same id in another workspace", async () => {
    // No outer workspace predicate: only the filter's own inbox subquery can
    // keep the foreign contact (same PSID, same channel) out.
    const scope = inArray(schema.contactModel.id, [
      ...fixture.contacts,
      fixture.foreignContact,
    ])
    expect(
      await matching(
        { field: "messengerPsid", operator: "eq", value: PSID },
        scope,
      ),
    ).toEqual(ids(2))
    expect(
      await matching(
        { field: "whatsappId", operator: "eq", value: WA_PHONE },
        scope,
      ),
    ).toEqual(ids(0))
  })

  test("does not match an id that only survives in the identity history", async () => {
    expect(
      await matching({
        field: "whatsappId",
        operator: "eq",
        value: ROTATED_AWAY_PHONE,
      }),
    ).toEqual([])
  })

  test("contactId matches the primary key and its complement", async () => {
    const [c0, c1] = fixture.contacts as [string, string]
    expect(
      await matching({ field: "contactId", operator: "eq", value: c0 }),
    ).toEqual([c0])
    expect(
      await matching({ field: "contactId", operator: "in", value: [c0, c1] }),
    ).toEqual([c0, c1].sort())
    expect(
      await matching({ field: "contactId", operator: "ne", value: c0 }),
    ).toEqual(fixture.contacts.filter((id) => id !== c0).sort())
    expect(
      await matching({
        field: "contactId",
        operator: "notIn",
        value: [c0, c1],
      }),
    ).toEqual(fixture.contacts.filter((id) => id !== c0 && id !== c1).sort())
  })

  test("a malformed condition matches nobody", async () => {
    expect(
      await matching({ field: "contactId", operator: "eq", value: "abc" }),
    ).toEqual([])
    expect(
      await matching({ field: "whatsappId", operator: "eq", value: "n/a" }),
    ).toEqual([])
  })

  test("an unresolved flow variable or a partly invalid list matches nobody, even for a negative operator", async () => {
    for (const condition of [
      { field: "messengerPsid", operator: "ne", value: "{{deleted_psid}}" },
      { field: "messengerPsid", operator: "notIn", value: [PSID, "{{x}}"] },
      { field: "whatsappId", operator: "eq", value: "{{phone_2}}" },
      { field: "whatsappId", operator: "notIn", value: ["84911111111", ""] },
      { field: "whatsappId", operator: "in", value: ["84911111111", "n/a"] },
    ]) {
      expect(await matching(condition)).toEqual([])
    }
  })
})
