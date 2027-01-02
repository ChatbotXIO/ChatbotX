// @vitest-environment node

/**
 * A rule for every customer stores organic conversion rows too. Every ad report
 * and ad audience must read only the ad-caused ones: an attributed row and a
 * WhatsApp row without an ad id count, an organic row does not.
 *
 * Every case runs in a transaction that is rolled back. Skipped unless
 * `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`. Never on the dev database.
 */

import { and, eq, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { buildCtwaSegmentContactExists } from "../../src/queries/contact-filter"
import { buildRelationSetWhere } from "../../src/queries/contact-filter/relation-sets"
import { relations } from "../../src/relations"
import { relationsFilterToSQL } from "../../src/relations-filter"
import { adsConversionEventRepository } from "../../src/repositories/ads-conversion-event/repository"
import { conversionEventFunnelMethods } from "../../src/repositories/conversion-event/funnel"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedMessengerIntegration,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const DEV_DATABASE = "chatbotx"
const serverUrl = realDatabaseUrl()
const databaseUrl =
  serverUrl && new URL(serverUrl).pathname !== `/${DEV_DATABASE}`
    ? serverUrl
    : null

const AD_ID = "1001"
const OCCURRED_AT = new Date("2026-08-05T12:00:00.000Z")
const RANGE = {
  since: new Date("2026-08-01T00:00:00.000Z"),
  until: new Date("2026-08-10T23:59:59.999Z"),
}

/**
 * Three customers with one `lead` each, in the working table, the history and
 * the per-contact summary, each linked to an ad touch (so only the event's own
 * attribution can tell the organic one apart).
 */
const seed = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "ad-caused",
    suffix,
  })
  const messengerInboxId = await seedInbox(tx, {
    name: "messenger",
    channel: "messenger",
    sourceId: `page-${suffix}`,
    workspaceId,
  })
  const messengerId = await seedMessengerIntegration(tx, {
    pageId: `page-${suffix}`,
    name: "page",
    workspaceId,
    inboxId: messengerInboxId,
  })
  const whatsappInboxId = await seedInbox(tx, {
    name: "whatsapp",
    channel: "whatsapp",
    sourceId: `wa-${suffix}`,
    workspaceId,
  })
  const [whatsapp] = await tx
    .insert(schema.integrationWhatsappModel)
    .values({
      auth: {},
      phoneNumberId: `pn-${suffix}`,
      wabaId: "waba-1",
      businessId: "biz-1",
      name: "WA",
      displayPhoneNumber: "+84 90",
      workspaceId,
      inboxId: whatsappInboxId,
    })
    .returning({ id: schema.integrationWhatsappModel.id })

  const addCustomer = async (
    name: "organic" | "attributed" | "whatsapp",
  ): Promise<string> => {
    const isWhatsapp = name === "whatsapp"
    const channel = isWhatsapp ? "whatsapp" : "messenger"
    const integrationId = isWhatsapp ? (whatsapp?.id ?? "") : messengerId
    const adId = name === "attributed" ? AD_ID : null
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const contactId = contact?.id ?? ""
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contactId,
        contactId,
        inboxId: isWhatsapp ? whatsappInboxId : messengerInboxId,
        channel,
        source: channel,
        sourceId: `chat-${name}-${suffix}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    const contactInboxId = contactInbox?.id ?? ""
    const [touch] = await tx
      .insert(schema.contactReferralEventModel)
      .values({
        workspaceId,
        contactId,
        contactInboxId,
        channel,
        type: "ad",
        provider: "meta",
        adId: AD_ID,
        occurredAt: OCCURRED_AT,
        dedupKey: `touch-${name}-${suffix}`,
      })
      .returning({ id: schema.contactReferralEventModel.id })
    const referralId = touch?.id ?? ""
    const [event] = await tx
      .insert(schema.adsConversionEventModel)
      .values({
        workspaceId,
        channel,
        ...(isWhatsapp
          ? {
              integrationWhatsappId: integrationId,
              wabaId: "waba-1",
              ctwaClid: `clid-${suffix}`,
              source: "automatic" as const,
            }
          : {
              integrationMessengerId: integrationId,
              source: "rule" as const,
            }),
        eventType: "lead",
        adId,
        contactInboxId,
        referralEventId: referralId,
        occurredAt: OCCURRED_AT,
        sourceEventId: `evt-${name}-${suffix}`,
        capiStatus: "sent",
      })
      .returning({ id: schema.adsConversionEventModel.id })
    await tx.insert(schema.contactConversionModel).values({
      workspaceId,
      contactId,
      eventType: "lead",
      adId: adId ?? "",
      channel,
      integrationId,
      occurredDate: "2026-08-05",
    })
    await tx.insert(schema.conversionEventModel).values({
      id: `ac_${event?.id}`,
      occurredAt: OCCURRED_AT,
      workspaceId,
      originStore: "adsConversion",
      originId: event?.id ?? "",
      platform: "meta",
      destinationKey: `meta:${integrationId}`,
      channel,
      event: "lead",
      providerEventName: "LeadSubmitted",
      source: "autoSend",
      rawSource: "rule",
      status: "sent",
      contactId,
      contactInboxId,
      adId,
      referralId,
      recordedAt: OCCURRED_AT,
    })
    return contactId
  }

  const organic = await addCustomer("organic")
  const attributed = await addCustomer("attributed")
  const viaWhatsapp = await addCustomer("whatsapp")

  return { workspaceId, organic, adCaused: [attributed, viaWhatsapp].sort() }
}

const total = (rows: { count: number }[]): number =>
  rows.reduce((sum, row) => sum + row.count, 0)

describe.skipIf(!databaseUrl)("ad-caused conversion reads", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    const { rows } = await client.query<{ name: string }>(
      "SELECT current_database() AS name",
    )
    expect(rows[0]?.name).not.toBe(DEV_DATABASE)
    db = drizzle({ client, schema, relations }) as unknown as DatabaseClient
  })

  afterAll(async () => {
    await client.end()
  })

  test.each([
    ["the per-contact summary", true],
    ["the working table", false],
  ])("the contact filters read only ad-caused rows from %s", async (_store, backfilled) => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, organic, adCaused } = await seed(tx)
      await tx
        .delete(schema.conversionHistoryBackfillModel)
        .where(eq(schema.conversionHistoryBackfillModel.store, "adsConversion"))
      if (backfilled) {
        await tx
          .insert(schema.conversionHistoryBackfillModel)
          .values({ store: "adsConversion", doneAt: new Date() })
      }
      const ids = async (where: ReturnType<typeof sql>) => {
        const rows = await tx
          .select({ id: schema.contactModel.id })
          .from(schema.contactModel)
          .where(and(eq(schema.contactModel.workspaceId, workspaceId), where))
        return rows.map((row) => row.id).sort()
      }
      const adConversion = (operator: string, value?: string[]) =>
        ids(
          relationsFilterToSQL(
            schema.contactModel,
            buildRelationSetWhere("ctwaConversion", operator, value),
          ) ?? sql`FALSE`,
        )

      expect(await adConversion("in", ["lead"])).toEqual(adCaused)
      expect(await adConversion("notIn", ["lead"])).toEqual([organic])
      expect(await adConversion("isEmpty")).toEqual([organic])
      const retarget = buildCtwaSegmentContactExists(
        { segment: "leads", workspaceId, ...RANGE },
        schema.contactModel.id,
        schema.contactModel.workspaceId,
      )
      expect(await ids(sql`EXISTS (${retarget})`)).toEqual(adCaused)
    })
  })

  test("the working-table funnel and export read only ad-caused rows; delivery counts every row", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, adCaused } = await seed(tx)
      const input = { workspaceId, ...RANGE, allChannels: true }

      expect(
        total(
          await adsConversionEventRepository.countConversionEventsByAd(
            input,
            tx,
          ),
        ),
      ).toBe(2)
      expect(
        total(
          await adsConversionEventRepository.countConversionEventsByDayAndAd(
            input,
            tx,
          ),
        ),
      ).toBe(2)
      const page = await adsConversionEventRepository.listExportSegmentRows(
        { ...input, segment: "leads", limit: 10 },
        tx,
      )
      expect(page.rows.map((row) => row.contactId).sort()).toEqual(adCaused)
      expect(
        total(await adsConversionEventRepository.countByCapiStatus(input, tx)),
      ).toBe(3)
    })
  })

  test("the history funnel and export read only ad-caused rows; delivery counts every row", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId, adCaused } = await seed(tx)
      const input = { workspaceId, ...RANGE }

      expect(
        total(await conversionEventFunnelMethods.countFunnelByAd(input, tx)),
      ).toBe(2)
      expect(
        total(
          await conversionEventFunnelMethods.countFunnelByDayAndAd(input, tx),
        ),
      ).toBe(2)
      const page = await conversionEventFunnelMethods.listAdsExportRows(
        { ...input, event: "lead", limit: 10 },
        tx,
      )
      expect(page.rows.map((row) => row.contactId).sort()).toEqual(adCaused)
      expect(
        total(await conversionEventFunnelMethods.countAdsByStatus(input, tx)),
      ).toBe(3)
    })
  })
})
