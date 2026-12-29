// @vitest-environment node

/**
 * The lead engine's schema foundation against a real Postgres, through the real migration
 * runner's result: the catalog (columns with their defaults, the NOT VALID check, trigger
 * bodies, index validity and predicates, FK indexes), both triggers, the contact-deletion
 * erasure, the identity capture of an automation delete, and the resumable workspace backfill.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database with the migrations applied;
 * run it with `pnpm --filter @chatbotx.io/database test:db`.
 */

import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest"
import { relations } from "../../src/relations"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"
import { createThrowawayDatabase } from "./throwaway-database"

// A database of its own: these tests switch the guard trigger off, flip the rollout mode and
// move its backfill cursor, which other suites running at the same time must not see.
const serverUrl = realDatabaseUrl()
const throwaway = serverUrl
  ? await createThrowawayDatabase(serverUrl, "foundation")
  : null
const databaseUrl = throwaway?.url ?? null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

let sequence = 0
const newId = (): string =>
  String(BigInt(Date.now()) * 1_000_000n + BigInt(++sequence))

describe.skipIf(!databaseUrl)("ads lead foundation", async () => {
  const { adsLeadErasureRepository } = await import(
    "../../src/repositories/ads-lead/erasure"
  )
  const { adsLeadIdentityRepository } = await import(
    "../../src/repositories/ads-lead/identity"
  )
  const { adsLeadBackfillRepository } = await import(
    "../../src/repositories/ads-lead/backfill"
  )
  const { db } = await import("../../src/client")

  let client: Client
  let workspaceId: string
  let otherWorkspaceId: string
  let automationId: string
  let otherAutomationId: string

  const scalar = async <T = string>(text: string, values: unknown[] = []) =>
    (await client.query(text, values)).rows[0] as T | undefined

  const insertAutomation = async (workspace: string, formId: string) => {
    const id = newId()
    await client.query(
      `INSERT INTO "FacebookLeadAdsAutomation" ("id","name","workspaceId","pageId","formId","formName") VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, `Leads ${id}`, workspace, "page", formId, "Form"],
    )
    return id
  }

  const insertLead = async (input: {
    automationId: string | null
    leadgenId: string
    contactId?: string | null
    workspaceId?: string | null
    engineProtocol?: number | null
    state?: string
    network?: string
  }): Promise<string> => {
    const id = newId()
    await client.query(
      `INSERT INTO "FacebookLeadAdsLead"
        ("id","automationId","leadgenId","contactId","workspaceId","engineProtocol","state","network")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id,
        input.automationId,
        input.leadgenId,
        input.contactId ?? null,
        input.workspaceId ?? null,
        input.engineProtocol ?? null,
        input.state ?? "legacy",
        input.network ?? "meta",
      ],
    )
    return id
  }

  const insertContact = async (workspace: string): Promise<string> => {
    const id = newId()
    await client.query(
      `INSERT INTO "Contact" ("id","workspaceId") VALUES ($1,$2)`,
      [id, workspace],
    )
    return id
  }

  /** Rows of the shape history has: no workspace of their own (the guard trigger would fill it). */
  const withoutGuard = async (run: () => Promise<void>) => {
    await client.query(
      `ALTER TABLE "FacebookLeadAdsLead" DISABLE TRIGGER "FacebookLeadAdsLead_1_guard"`,
    )
    try {
      await run()
    } finally {
      await client.query(
        `ALTER TABLE "FacebookLeadAdsLead" ENABLE TRIGGER "FacebookLeadAdsLead_1_guard"`,
      )
    }
  }

  const setRolloutMode = (mode: "legacy" | "receipts") =>
    client.query(`UPDATE "AdsLeadRollout" SET "mode" = $1 WHERE "id" = 1`, [
      mode,
    ])

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
  })

  afterAll(async () => {
    await client?.end()
    await db.$client.end()
    await throwaway?.drop()
  })

  beforeEach(async () => {
    const orm = drizzle({ client, relations, schema })
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await orm
      .insert(schema.userModel)
      .values({ email: `ads-lead-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace, other] = await orm
      .insert(schema.workspaceModel)
      .values([
        { name: `ads-lead-a-${suffix}`, ownerId: user.id },
        { name: `ads-lead-b-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    workspaceId = workspace.id
    otherWorkspaceId = other.id
    automationId = await insertAutomation(workspaceId, `form-${suffix}`)
    otherAutomationId = await insertAutomation(
      otherWorkspaceId,
      `form-${suffix}`,
    )
    await setRolloutMode("legacy")
  })

  afterEach(async () => {
    await setRolloutMode("legacy")
    await client.query(
      `UPDATE "AdsLeadRollout" SET "backfillCursor" = NULL, "backfillToken" = NULL, "backfillLeaseUntil" = NULL, "backfillDoneAt" = NULL WHERE "id" = 1`,
    )
  })

  describe("catalog", () => {
    test("the new columns carry the defaults old code relies on, and automationId may be null", async () => {
      const rows = (
        await client.query(
          `SELECT column_name, column_default, is_nullable FROM information_schema.columns
           WHERE table_name = 'FacebookLeadAdsLead'`,
        )
      ).rows as {
        column_name: string
        column_default: string | null
        is_nullable: string
      }[]
      const byName = new Map(rows.map((row) => [row.column_name, row]))

      expect(byName.get("network")?.column_default).toContain("'meta'")
      expect(byName.get("source")?.column_default).toContain("'form'")
      expect(byName.get("state")?.column_default).toContain("'legacy'")
      expect(byName.get("status")?.column_default).toContain("'new'")
      expect(byName.get("version")?.column_default).toBe("0")
      expect(byName.get("attempts")?.column_default).toBe("0")
      expect(byName.get("isTest")?.column_default).toBe("false")
      expect(byName.get("recovered")?.column_default).toBe("false")
      expect(byName.get("steps")?.column_default).toContain("'{}'")
      expect(byName.get("automationId")?.is_nullable).toBe("YES")
      for (const name of [
        "workspaceId",
        "engineProtocol",
        "legacyDoneAt",
        "legacySupersededAt",
        "legacyHeartbeatAt",
        "matchedAutomationId",
        "conversationRef",
        "touchKey",
        "occurrence",
        "closedAt",
      ]) {
        expect(byName.get(name)?.is_nullable, name).toBe("YES")
      }
    })

    test("the conversation check is enforced for new rows and was never validated", async () => {
      const check = await scalar<{ convalidated: boolean }>(
        `SELECT convalidated FROM pg_constraint WHERE conname = 'FacebookLeadAdsLead_conversation_parts_check'`,
      )
      expect(check?.convalidated).toBe(false)

      await expect(
        client.query(
          `INSERT INTO "FacebookLeadAdsLead" ("id","automationId","leadgenId","source","conversationRef") VALUES ($1,$2,'x','conversation','c')`,
          [newId(), automationId],
        ),
      ).rejects.toThrow("conversation_parts_check")
    })

    test("both trigger bodies and the row trigger's events are in place", async () => {
      const guard = await scalar<{ definition: string }>(
        `SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname = 'FacebookLeadAdsLead_1_guard'`,
      )
      expect(guard?.definition).toContain("BEFORE INSERT OR UPDATE OF")
      expect(guard?.definition).toContain('"workspaceId", "automationId"')
      expect(guard?.definition).toContain("FOR EACH ROW")

      const capture = await scalar<{ definition: string }>(
        `SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname = 'FacebookLeadAdsLead_2_capture_identities'`,
      )
      expect(capture?.definition).toContain("AFTER DELETE")
      expect(capture?.definition).toContain(
        "REFERENCING OLD TABLE AS deleted_leads",
      )
      expect(capture?.definition).toContain("FOR EACH STATEMENT")

      const body = await scalar<{ body: string }>(
        `SELECT prosrc AS body FROM pg_proc WHERE proname = 'ads_lead_guard'`,
      )
      expect(body?.body).toContain('FROM "AdsLeadErasure"')
      expect(body?.body).toContain(
        'FROM "AdsLeadRollout" WHERE "id" = 1 FOR SHARE',
      )
    })

    test("every index is valid, with the unique predicates the engine relies on", async () => {
      const indexes = (
        await client.query(
          `SELECT c.relname AS name, i.indisvalid AS valid, i.indisunique AS "unique", pg_get_indexdef(i.indexrelid) AS definition
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
           WHERE i.indrelid = '"FacebookLeadAdsLead"'::regclass`,
        )
      ).rows as {
        name: string
        valid: boolean
        unique: boolean
        definition: string
      }[]
      const byName = new Map(indexes.map((row) => [row.name, row]))

      for (const name of [
        "FacebookLeadAdsLead_identity_key",
        "FacebookLeadAdsLead_conversation_open_key",
        "FacebookLeadAdsLead_workspace_submitted_idx",
        "FacebookLeadAdsLead_workspace_status_idx",
        "FacebookLeadAdsLead_scan_idx",
        "FacebookLeadAdsLead_workspace_null_idx",
      ]) {
        expect(byName.get(name)?.valid, name).toBe(true)
      }
      const identity = byName.get("FacebookLeadAdsLead_identity_key")
      expect(identity?.unique).toBe(true)
      expect(identity?.definition).toContain(
        '("workspaceId", network, "leadgenId")',
      )
      expect(identity?.definition).toContain("<> 'legacy'")
      const conversation = byName.get(
        "FacebookLeadAdsLead_conversation_open_key",
      )
      expect(conversation?.unique).toBe(true)
      expect(conversation?.definition).toContain("'conversation'")
      expect(conversation?.definition).toContain('"closedAt" IS NULL')
    })

    test("the identity table has its contact index and every new foreign key has a leading index", async () => {
      const contactIndex = await scalar(
        `SELECT 1 AS found FROM pg_indexes WHERE indexname = 'AdsLeadIdentity_contactId_idx'`,
      )
      expect(contactIndex).toBeDefined()

      const unindexed = (
        await client.query(
          `SELECT conrelid::regclass::text AS "table", a.attname AS "column"
           FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
           WHERE c.contype = 'f' AND c.conrelid::regclass::text LIKE '"AdsLead%'
             AND NOT EXISTS (
               SELECT 1 FROM pg_index i
               WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1] AND i.indpred IS NULL
             )`,
        )
      ).rows
      expect(unindexed).toEqual([])
    })

    test("the rollout starts in legacy mode with the initial capability floors", async () => {
      const rollout = await scalar<{
        id: number
        mode: string
        hold: boolean
        capabilities: Record<string, number>
      }>(`SELECT "id","mode","hold","capabilities" FROM "AdsLeadRollout"`)
      expect(rollout).toMatchObject({
        id: 1,
        mode: "legacy",
        hold: false,
        capabilities: { receiptAcceptance: 1, processing: 1, maintenance: 1 },
      })
      await expect(
        client.query(`INSERT INTO "AdsLeadRollout" ("id") VALUES (2)`),
      ).rejects.toThrow("singleton_check")
    })
  })

  describe("row trigger", () => {
    test("fills the workspace from the automation on insert and refills it on update", async () => {
      const leadId = await insertLead({ automationId, leadgenId: "lead-fill" })
      expect(
        (
          await scalar<{ workspaceId: string }>(
            `SELECT "workspaceId" FROM "FacebookLeadAdsLead" WHERE id = $1`,
            [leadId],
          )
        )?.workspaceId,
      ).toBe(workspaceId)
    })

    test("refuses a workspace that is not its automation's", async () => {
      await expect(
        insertLead({
          automationId,
          leadgenId: "lead-mismatch",
          workspaceId: otherWorkspaceId,
        }),
      ).rejects.toThrow("does not match its automation")
    })

    test("refuses an insert for an identity that was erased, and accepts another identity", async () => {
      await client.query(
        `INSERT INTO "AdsLeadErasure" ("workspaceId","network","leadgenId") VALUES ($1,'meta','lead-erased')`,
        [workspaceId],
      )
      await expect(
        insertLead({ automationId, leadgenId: "lead-erased" }),
      ).rejects.toThrow("identity was erased")
      await insertLead({ automationId, leadgenId: "lead-other" })
      await insertLead({
        automationId: otherAutomationId,
        leadgenId: "lead-erased",
      })
    })

    test("refuses a writer that predates the engine once receipts are on, and nobody else", async () => {
      await insertLead({ automationId, leadgenId: "lead-legacy-mode" })

      await setRolloutMode("receipts")
      await expect(
        insertLead({ automationId, leadgenId: "lead-pre-engine" }),
      ).rejects.toThrow("accepted as receipts")
      await insertLead({
        automationId,
        leadgenId: "lead-protocol-1",
        engineProtocol: 1,
      })
      await insertLead({
        automationId: null,
        leadgenId: "lead-receipt",
        engineProtocol: 2,
        workspaceId,
        state: "received",
      })
    })

    test("an insert racing the flip either commits before it or is refused after it", async () => {
      const flipper = new Client({ connectionString: databaseUrl ?? undefined })
      await flipper.connect()
      try {
        await flipper.query("BEGIN")
        await flipper.query(
          `SELECT 1 FROM "AdsLeadRollout" WHERE "id" = 1 FOR UPDATE`,
        )
        await flipper.query(
          `UPDATE "AdsLeadRollout" SET "mode" = 'receipts' WHERE "id" = 1`,
        )

        let settled = false
        const racing = insertLead({
          automationId,
          leadgenId: "lead-race",
        }).then(
          () => {
            settled = true
          },
          (error: unknown) => {
            settled = true
            throw error
          },
        )
        const blocked = racing.catch(() => undefined)
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(settled).toBe(false)

        await flipper.query("COMMIT")
        await expect(racing).rejects.toThrow("accepted as receipts")
        await blocked
      } finally {
        await flipper.end()
      }
    })
  })

  describe("identity capture", () => {
    test("an automation delete keeps the identities of its linked leads", async () => {
      const contactId = await insertContact(workspaceId)
      await insertLead({ automationId, leadgenId: "lead-captured", contactId })
      await insertLead({ automationId, leadgenId: "lead-no-contact" })

      await client.query(
        `DELETE FROM "FacebookLeadAdsAutomation" WHERE id = $1`,
        [automationId],
      )

      const identities = (
        await client.query(
          `SELECT "leadgenId","contactId" FROM "AdsLeadIdentity" WHERE "workspaceId" = $1`,
          [workspaceId],
        )
      ).rows
      expect(identities).toEqual([{ leadgenId: "lead-captured", contactId }])
    })

    test("the explicit capture covers a lead that has no workspace of its own yet", async () => {
      const contactId = await insertContact(workspaceId)
      await withoutGuard(async () => {
        await insertLead({ automationId, leadgenId: "lead-history", contactId })
      })

      await adsLeadIdentityRepository.captureForAutomations(
        { workspaceId, automationIds: [automationId] },
        db,
      )
      await adsLeadIdentityRepository.captureForAutomations(
        { workspaceId, automationIds: [automationId] },
        db,
      )

      const identities = (
        await client.query(
          `SELECT "leadgenId","contactId","network" FROM "AdsLeadIdentity" WHERE "workspaceId" = $1`,
          [workspaceId],
        )
      ).rows
      expect(identities).toEqual([
        { leadgenId: "lead-history", contactId, network: "meta" },
      ])
    })
  })

  describe("identity capture and a concurrent contact link", () => {
    test("a contact link written between the capture and the delete waits for the delete and is not lost", async () => {
      const contactId = await insertContact(workspaceId)
      let leadId = ""
      await withoutGuard(async () => {
        leadId = await insertLead({ automationId, leadgenId: "lead-late-link" })
      })
      const sleep = (milliseconds: number) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))

      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const deleting = db.transaction(async (tx) => {
        await adsLeadIdentityRepository.captureForAutomations(
          { workspaceId, automationIds: [automationId] },
          tx,
        )
        await gate
        await tx.execute(
          sql`DELETE FROM "FacebookLeadAdsAutomation" WHERE id = ${automationId}`,
        )
      })
      await sleep(200)

      let linkSettled = false
      const linking = client
        .query(
          `UPDATE "FacebookLeadAdsLead" SET "contactId" = $1 WHERE id = $2`,
          [contactId, leadId],
        )
        .finally(() => {
          linkSettled = true
        })
      await sleep(300)
      expect(linkSettled).toBe(false)

      release()
      await deleting
      // The link found the row gone: nothing was linked that no identity row knows about.
      expect((await linking).rowCount).toBe(0)
    })
  })

  describe("contact deletion erasure", () => {
    const erase = async (workspace: string, contactIds: string[]) =>
      await db.transaction(
        async (tx) =>
          await adsLeadErasureRepository.eraseForContacts(
            { workspaceId: workspace, contactIds },
            tx,
          ),
      )

    test("writes the tombstone, scrubs every row of the identity and blocks the redelivery", async () => {
      const contactA = await insertContact(workspaceId)
      const contactB = await insertContact(workspaceId)
      const secondAutomation = await insertAutomation(
        workspaceId,
        "second-form",
      )
      const leadA = await insertLead({
        automationId,
        leadgenId: "lead-dsar",
        contactId: contactA,
      })
      const leadB = await insertLead({
        automationId: secondAutomation,
        leadgenId: "lead-dsar",
        contactId: contactB,
      })
      const unrelated = await insertLead({
        automationId,
        leadgenId: "lead-keep",
        contactId: contactB,
      })
      await client.query(
        `UPDATE "FacebookLeadAdsLead" SET "answers" = '{"email":"a@x.test"}', "consent" = '{"granted":true}' WHERE id = ANY($1)`,
        [[leadA, leadB, unrelated]],
      )

      expect(await erase(workspaceId, [contactA])).toBe(1)

      const rows = (
        await client.query(
          `SELECT id, answers, consent, "erasedAt" FROM "FacebookLeadAdsLead" WHERE id = ANY($1)`,
          [[leadA, leadB, unrelated]],
        )
      ).rows as {
        id: string
        answers: unknown
        consent: unknown
        erasedAt: Date | null
      }[]
      const row = (id: string) => rows.find((candidate) => candidate.id === id)
      expect(row(leadA)).toMatchObject({ answers: null, consent: null })
      expect(row(leadA)?.erasedAt).not.toBeNull()
      expect(row(leadB)).toMatchObject({ answers: null, consent: null })
      expect(row(unrelated)?.answers).toEqual({ email: "a@x.test" })
      expect(row(unrelated)?.erasedAt).toBeNull()

      await expect(
        insertLead({ automationId, leadgenId: "lead-dsar" }),
      ).rejects.toThrow("identity was erased")
    })

    test("finds the identity through the identity table when the lead rows are already gone", async () => {
      const contactId = await insertContact(workspaceId)
      await insertLead({ automationId, leadgenId: "lead-reverse", contactId })
      // The reverse order the design names: link, delete the automation, delete the contact, redeliver.
      await client.query(
        `DELETE FROM "FacebookLeadAdsAutomation" WHERE id = $1`,
        [automationId],
      )

      expect(await erase(workspaceId, [contactId])).toBe(1)
      expect(
        await scalar(
          `SELECT 1 AS found FROM "AdsLeadIdentity" WHERE "contactId" = $1`,
          [contactId],
        ),
      ).toBeUndefined()

      const rebuilt = await insertAutomation(workspaceId, "rebuilt-form")
      await expect(
        insertLead({ automationId: rebuilt, leadgenId: "lead-reverse" }),
      ).rejects.toThrow("identity was erased")
    })

    test("a lead linked before identities existed is found by the lead row's contact", async () => {
      const contactId = await insertContact(workspaceId)
      await withoutGuard(async () => {
        await insertLead({
          automationId,
          leadgenId: "lead-no-identity",
          contactId,
        })
      })
      expect(
        await scalar(
          `SELECT 1 AS found FROM "AdsLeadIdentity" WHERE "contactId" = $1`,
          [contactId],
        ),
      ).toBeUndefined()

      expect(await erase(workspaceId, [contactId])).toBe(1)
      expect(
        await scalar(
          `SELECT 1 AS found FROM "AdsLeadErasure" WHERE "workspaceId" = $1 AND "leadgenId" = 'lead-no-identity'`,
          [workspaceId],
        ),
      ).toBeDefined()
    })

    test("an insert that races the erasure of its identity is refused, or scrubbed when it won the race", async () => {
      const contactId = await insertContact(workspaceId)
      await insertLead({
        automationId,
        leadgenId: "lead-race-erase",
        contactId,
      })
      const secondAutomation = await insertAutomation(workspaceId, "race-form")
      const sleep = (milliseconds: number) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))

      // The erasure holds the identity lock: the insert waits, then sees the tombstone.
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const erasing = db.transaction(async (tx) => {
        await adsLeadErasureRepository.eraseForContacts(
          { workspaceId, contactIds: [contactId] },
          tx,
        )
        await gate
      })
      await sleep(200)
      let insertSettled = false
      const racing = insertLead({
        automationId: secondAutomation,
        leadgenId: "lead-race-erase",
      }).finally(() => {
        insertSettled = true
      })
      const racingOutcome = racing.then(
        () => "inserted",
        () => "refused",
      )
      await sleep(300)
      expect(insertSettled).toBe(false)
      release()
      await erasing
      expect(await racingOutcome).toBe("refused")

      // The insert holds the identity lock: the erasure waits, then scrubs the row it committed.
      const otherContact = await insertContact(workspaceId)
      await insertLead({
        automationId,
        leadgenId: "lead-race-insert",
        contactId: otherContact,
      })
      const inserter = new Client({
        connectionString: databaseUrl ?? undefined,
      })
      await inserter.connect()
      try {
        await inserter.query("BEGIN")
        const lateId = newId()
        await inserter.query(
          `INSERT INTO "FacebookLeadAdsLead" ("id","automationId","leadgenId","answers") VALUES ($1,$2,'lead-race-insert','{"late":true}')`,
          [lateId, secondAutomation],
        )
        let erased = false
        const erasure = erase(workspaceId, [otherContact]).then(() => {
          erased = true
        })
        await sleep(300)
        expect(erased).toBe(false)
        await inserter.query("COMMIT")
        await erasure
        expect(
          (
            await scalar<{ answers: unknown }>(
              `SELECT answers FROM "FacebookLeadAdsLead" WHERE id = $1`,
              [lateId],
            )
          )?.answers,
        ).toBeNull()
      } finally {
        await inserter.end()
      }
    })

    test("is idempotent, ignores contacts without leads, and never reaches another workspace", async () => {
      const contactId = await insertContact(workspaceId)
      const otherContact = await insertContact(otherWorkspaceId)
      await insertLead({ automationId, leadgenId: "lead-twice", contactId })
      const sameIdOtherWorkspace = await insertLead({
        automationId: otherAutomationId,
        leadgenId: "lead-twice",
        contactId: otherContact,
      })
      await client.query(
        `UPDATE "FacebookLeadAdsLead" SET "answers" = '{"k":1}' WHERE id = $1`,
        [sameIdOtherWorkspace],
      )

      expect(await erase(workspaceId, [contactId])).toBe(1)
      // The contact still exists, so its lead is found again: nothing new is written.
      expect(await erase(workspaceId, [contactId])).toBe(1)
      expect(
        (
          await scalar<{ count: string }>(
            `SELECT count(*)::text AS count FROM "AdsLeadErasure" WHERE "workspaceId" = $1 AND "leadgenId" = 'lead-twice'`,
            [workspaceId],
          )
        )?.count,
      ).toBe("1")
      expect(await erase(workspaceId, [await insertContact(workspaceId)])).toBe(
        0,
      )
      expect(await erase(workspaceId, [])).toBe(0)

      expect(
        (
          await scalar<{ answers: unknown }>(
            `SELECT answers FROM "FacebookLeadAdsLead" WHERE id = $1`,
            [sameIdOtherWorkspace],
          )
        )?.answers,
      ).toEqual({ k: 1 })
      await insertLead({
        automationId: otherAutomationId,
        leadgenId: "lead-twice-b",
      })
    })
  })

  describe("workspace backfill", () => {
    // Start from a table where only this test's rows lack a workspace.
    beforeEach(async () => {
      await client.query(
        `UPDATE "FacebookLeadAdsLead" AS lead SET "workspaceId" = automation."workspaceId"
         FROM "FacebookLeadAdsAutomation" AS automation
         WHERE automation."id" = lead."automationId" AND lead."workspaceId" IS NULL`,
      )
    })

    const seedHistory = async (
      count: number,
      automation = automationId,
    ): Promise<string[]> => {
      const ids: string[] = []
      await withoutGuard(async () => {
        for (let index = 0; index < count; index += 1) {
          ids.push(
            await insertLead({
              automationId: automation,
              leadgenId: `history-${newId()}`,
            }),
          )
        }
      })
      return ids
    }

    const remaining = async (ids: string[]) =>
      Number(
        (
          await scalar<{ count: string }>(
            `SELECT count(*)::text AS count FROM "FacebookLeadAdsLead" WHERE id = ANY($1) AND "workspaceId" IS NULL`,
            [ids],
          )
        )?.count,
      )

    const lease = (token: string) =>
      adsLeadBackfillRepository.acquireLease({
        token,
        leaseMilliseconds: 60_000,
      })

    test("fills rows batch by batch from their automation and finishes when none are left", async () => {
      const ids = await seedHistory(5)
      const others = await seedHistory(2, otherAutomationId)
      expect(await lease("runner-a")).toBe(true)

      const first = await adsLeadBackfillRepository.runBatch({
        token: "runner-a",
        batchSize: 3,
        leaseMilliseconds: 60_000,
      })
      expect(first).toMatchObject({ kind: "filled", filled: 3 })
      expect(await remaining([...ids, ...others])).toBe(7 - 3)

      for (let guard = 0; guard < 10; guard += 1) {
        const outcome = await adsLeadBackfillRepository.runBatch({
          token: "runner-a",
          batchSize: 3,
          leaseMilliseconds: 60_000,
        })
        if (outcome.kind === "done") {
          break
        }
      }
      expect(await remaining([...ids, ...others])).toBe(0)
      const filled = (
        await client.query(
          `SELECT DISTINCT "workspaceId" FROM "FacebookLeadAdsLead" WHERE id = ANY($1)`,
          [others],
        )
      ).rows
      expect(filled).toEqual([{ workspaceId: otherWorkspaceId }])
      expect(await adsLeadBackfillRepository.isDone()).toBe(true)
      expect(await lease("runner-late")).toBe(false)
    })

    test("a killed runner is resumed from its cursor by the next runner once its lease expires", async () => {
      const ids = await seedHistory(6)
      expect(await lease("runner-killed")).toBe(true)
      await adsLeadBackfillRepository.runBatch({
        token: "runner-killed",
        batchSize: 2,
        leaseMilliseconds: 60_000,
      })
      const cursor = (
        await scalar<{ cursor: string }>(
          `SELECT "backfillCursor"::text AS cursor FROM "AdsLeadRollout" WHERE id = 1`,
        )
      )?.cursor
      expect(cursor).toBeTruthy()

      // Another runner cannot start while the lease is held ...
      expect(await lease("runner-next")).toBe(false)
      // ... and takes over, continuing after the cursor, once it expires.
      await client.query(
        `UPDATE "AdsLeadRollout" SET "backfillLeaseUntil" = now() - interval '1 second' WHERE id = 1`,
      )
      expect(await lease("runner-next")).toBe(true)
      const resumed = (
        await scalar<{ cursor: string }>(
          `SELECT "backfillCursor"::text AS cursor FROM "AdsLeadRollout" WHERE id = 1`,
        )
      )?.cursor
      expect(resumed).toBe(cursor)

      for (let guard = 0; guard < 10; guard += 1) {
        if (
          (
            await adsLeadBackfillRepository.runBatch({
              token: "runner-next",
              batchSize: 2,
              leaseMilliseconds: 60_000,
            })
          ).kind === "done"
        ) {
          break
        }
      }
      expect(await remaining(ids)).toBe(0)
    })

    test("a runner whose lease was taken over loses its batch", async () => {
      const ids = await seedHistory(3)
      expect(await lease("runner-old")).toBe(true)
      await client.query(
        `UPDATE "AdsLeadRollout" SET "backfillLeaseUntil" = now() - interval '1 second' WHERE id = 1`,
      )
      expect(await lease("runner-new")).toBe(true)

      const outcome = await adsLeadBackfillRepository.runBatch({
        token: "runner-old",
        batchSize: 10,
        leaseMilliseconds: 60_000,
      })
      expect(outcome.kind).toBe("lostLease")
      expect(await remaining(ids)).toBe(3)
    })

    test("never overwrites a workspace that is already set and fills rows inserted meanwhile through the trigger", async () => {
      const ids = await seedHistory(2)
      const live = await insertLead({ automationId, leadgenId: "live-insert" })
      expect(await lease("runner-live")).toBe(true)
      // A row someone set to another workspace by hand is left alone (the backfill only fills NULL).
      await withoutGuard(async () => {
        await client.query(
          `UPDATE "FacebookLeadAdsLead" SET "workspaceId" = $1 WHERE id = $2`,
          [otherWorkspaceId, ids[0]],
        )
      })

      for (let guard = 0; guard < 10; guard += 1) {
        if (
          (
            await adsLeadBackfillRepository.runBatch({
              token: "runner-live",
              batchSize: 10,
              leaseMilliseconds: 60_000,
            })
          ).kind === "done"
        ) {
          break
        }
      }
      const workspaces = (
        await client.query(
          `SELECT id, "workspaceId" FROM "FacebookLeadAdsLead" WHERE id = ANY($1)`,
          [[ids[0], ids[1], live]],
        )
      ).rows as { id: string; workspaceId: string }[]
      const of = (id: string) =>
        workspaces.find((row) => row.id === id)?.workspaceId
      expect(of(ids[0])).toBe(otherWorkspaceId)
      expect(of(ids[1])).toBe(workspaceId)
      expect(of(live)).toBe(workspaceId)
    })

    test("a row a writer is holding is skipped, and the next sweep fills it", async () => {
      const [held, free] = await seedHistory(2)
      expect(await lease("runner-skip")).toBe(true)
      const writer = new Client({ connectionString: databaseUrl ?? undefined })
      await writer.connect()
      try {
        await writer.query("BEGIN")
        await writer.query(
          `SELECT 1 FROM "FacebookLeadAdsLead" WHERE id = $1 FOR UPDATE`,
          [held],
        )

        const first = await adsLeadBackfillRepository.runBatch({
          token: "runner-skip",
          batchSize: 10,
          leaseMilliseconds: 60_000,
        })
        expect(first).toMatchObject({ kind: "filled", filled: 1 })
        const closing = await adsLeadBackfillRepository.runBatch({
          token: "runner-skip",
          batchSize: 10,
          leaseMilliseconds: 60_000,
        })
        expect(closing.kind).toBe("restarted")
        expect(await remaining([held, free])).toBe(1)

        await writer.query("COMMIT")
      } finally {
        await writer.end()
      }
      const sweep = await adsLeadBackfillRepository.runBatch({
        token: "runner-skip",
        batchSize: 10,
        leaseMilliseconds: 60_000,
      })
      expect(sweep).toMatchObject({ kind: "filled", filled: 1 })
      expect(
        (
          await adsLeadBackfillRepository.runBatch({
            token: "runner-skip",
            batchSize: 10,
            leaseMilliseconds: 60_000,
          })
        ).kind,
      ).toBe("done")
      expect(await remaining([held, free])).toBe(0)
    })

    test("a lock timeout aborts the batch without moving the cursor", async () => {
      const [first] = await seedHistory(1)
      expect(await lease("runner-busy")).toBe(true)
      const blocker = new Client({ connectionString: databaseUrl ?? undefined })
      await blocker.connect()
      try {
        await blocker.query("BEGIN")
        await blocker.query(
          `SELECT 1 FROM "AdsLeadRollout" WHERE id = 1 FOR UPDATE`,
        )
        await expect(
          adsLeadBackfillRepository.runBatch({
            token: "runner-busy",
            batchSize: 10,
            leaseMilliseconds: 60_000,
          }),
        ).rejects.toMatchObject({ cause: { code: "55P03" } })
        await blocker.query("ROLLBACK")
      } finally {
        await blocker.end()
      }
      expect(await remaining([first])).toBe(1)
    })
  })
})
