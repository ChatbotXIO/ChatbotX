// @vitest-environment node

/**
 * The exact `clickedAd` selector (`adClick`) against a real PostgreSQL: one
 * ad of one network, in a time range, on a channel or inboxes, all matched on
 * the same click. Old numeric `clickedAd` conditions are not touched. Every
 * case runs in a transaction that is rolled back. Skipped unless
 * `DATABASE_URL` points at a reachable database.
 */

import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import { buildContactListWhere } from "../../src/repositories/contact/list-where"
import { contactRepository } from "../../src/repositories/contact/repository"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedInbox,
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const FROM = "2026-12-01T00:00:00+07:00"
const TO = "2026-12-08T00:00:00+07:00"
// Inside the range, and the two ends of it.
const IN_RANGE = new Date("2026-12-03T05:00:00.000Z")
const AT_FROM = new Date("2026-11-30T17:00:00.000Z")
const AT_TO = new Date("2026-12-07T17:00:00.000Z")

type Provider = "meta" | "google" | "tiktok"

type Click = {
  provider: Provider | null
  adId?: string | null
  adGroupId?: string | null
  campaignId?: string | null
  occurredAt?: Date
  channel?: string
}

const seedWorld = async (tx: DatabaseClient, prefix: string) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, { prefix, suffix })
  const pageInbox = await seedInbox(tx, {
    name: "page",
    channel: "messenger",
    sourceId: `page-${suffix}`,
    workspaceId,
  })
  const zaloInbox = await seedInbox(tx, {
    name: "zalo",
    channel: "zalo",
    sourceId: `zalo-${suffix}`,
    workspaceId,
  })
  let sequence = 0

  /** A contact whose clicks all reached `inboxId`. */
  const contactWith = async (
    clicks: Click[],
    inboxId = pageInbox,
  ): Promise<string> => {
    sequence += 1
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const contactId = contact?.id ?? ""
    const channel = inboxId === zaloInbox ? "zalo" : "messenger"
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contactId,
        contactId,
        inboxId,
        channel,
        source: channel,
        sourceId: `chat-${sequence}-${suffix}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    if (clicks.length > 0) {
      await tx.insert(schema.contactReferralEventModel).values(
        clicks.map((click, index) => ({
          workspaceId,
          contactId,
          contactInboxId: contactInbox?.id ?? "",
          channel: click.channel ?? channel,
          type: "ad" as const,
          provider: click.provider,
          occurredAt: click.occurredAt ?? IN_RANGE,
          adId: click.adId ?? null,
          adGroupId: click.adGroupId ?? null,
          campaignId: click.campaignId ?? null,
          dedupKey: `ad:${sequence}:${index}`,
        })),
      )
    }
    return contactId
  }

  return { workspaceId, pageInbox, zaloInbox, contactWith }
}

type AdClick = {
  network: Provider
  adKey: string | null
  campaignId?: string | null
  from?: string
  to?: string
  channel?: string
  inboxIds?: string[]
}

const listAndCount = async (
  tx: DatabaseClient,
  workspaceId: string,
  conditions: Record<string, unknown>[],
) => {
  const where = buildContactListWhere({
    workspaceId,
    contactFilter: { operator: "and", conditions },
    includeEmailAndPhone: true,
  })
  const rows = await tx.query.contactModel.findMany({
    where,
    columns: { id: true },
  })
  const count = await contactRepository.count({ client: tx, where })
  return { ids: rows.map((row) => row.id).sort(), count }
}

const clicked = (adClick: AdClick) => ({
  field: "clickedAd",
  operator: "in",
  adClick: { from: FROM, to: TO, ...adClick },
})

const sorted = (...ids: string[]) => [...ids].sort()

const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
  withRolledBackTransaction(db, fn)

describe.skipIf(!databaseUrl)("clickedAd exact selector (adClick)", () => {
  test("the same ad id on another network is another ad", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-network")
      const meta = await w.contactWith([{ provider: "meta", adId: "777" }])
      const tiktok = await w.contactWith([{ provider: "tiktok", adId: "777" }])
      const metaOnly = await listAndCount(tx, w.workspaceId, [
        clicked({ network: "meta", adKey: "777" }),
      ])
      expect(metaOnly).toEqual({ ids: [meta], count: 1 })
      const tiktokOnly = await listAndCount(tx, w.workspaceId, [
        clicked({ network: "tiktok", adKey: "777" }),
      ])
      expect(tiktokOnly).toEqual({ ids: [tiktok], count: 1 })
    }))

  test("Google: the same ad id in another ad group is another ad", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-google")
      const groupA = await w.contactWith([
        { provider: "google", adGroupId: "11", adId: "500" },
      ])
      await w.contactWith([
        { provider: "google", adGroupId: "22", adId: "500" },
      ])
      // No ad group: the key is unknown, never the bare ad id.
      const noGroup = await w.contactWith([
        { provider: "google", adGroupId: null, adId: "500" },
      ])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "google", adKey: "11~500" }),
        ]),
      ).toEqual({ ids: [groupA], count: 1 })
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "google", adKey: null }),
        ]),
      ).toEqual({ ids: [noGroup], count: 1 })
    }))

  test("adKeys match every stored key of one ad (Upgraded Smart+ creatives)", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-keys")
      const creativeA = await w.contactWith([
        { provider: "tiktok", adId: "c1" },
      ])
      const creativeB = await w.contactWith([
        { provider: "tiktok", adId: "c2" },
      ])
      await w.contactWith([{ provider: "tiktok", adId: "other" }])
      expect(
        await listAndCount(tx, w.workspaceId, [
          {
            field: "clickedAd",
            operator: "in",
            adClick: {
              from: FROM,
              to: TO,
              network: "tiktok",
              adKey: "v2-1",
              adKeys: ["v2-1", "c1", "c2"],
            },
          },
        ]),
      ).toEqual({ ids: sorted(creativeA, creativeB), count: 2 })
    }))

  test("non-numeric ad ids match exactly", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-text")
      const text = await w.contactWith([
        { provider: "tiktok", adId: "ad_7A-x" },
      ])
      await w.contactWith([{ provider: "tiktok", adId: "AD_7A-X" }])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "tiktok", adKey: "ad_7A-x" }),
        ]),
      ).toEqual({ ids: [text], count: 1 })
    }))

  test("unknown ad: no ad id (or an empty one) on that network only", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-unknown")
      const noId = await w.contactWith([{ provider: "meta", adId: null }])
      const emptyId = await w.contactWith([{ provider: "meta", adId: "" }])
      await w.contactWith([{ provider: "meta", adId: "1" }])
      await w.contactWith([{ provider: "google", adId: null }])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "meta", adKey: null }),
        ]),
      ).toEqual({ ids: sorted(noId, emptyId), count: 2 })
    }))

  test("unknown ad per campaign: each campaign the click carried is its own audience", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-unknown-campaign")
      const inA = await w.contactWith([
        { provider: "meta", adId: null, campaignId: "camp-a" },
      ])
      const inB = await w.contactWith([
        { provider: "meta", adId: null, campaignId: "camp-b" },
      ])
      const noCampaign = await w.contactWith([{ provider: "meta", adId: null }])
      // The campaign and the unknown ad must hold on the same click.
      await w.contactWith([
        { provider: "meta", adId: "1", campaignId: "camp-a" },
        { provider: "meta", adId: null, campaignId: "camp-b" },
      ])
      const audience = (campaignId: string | null) =>
        listAndCount(tx, w.workspaceId, [
          clicked({ network: "meta", adKey: null, campaignId }),
        ])
      expect(await audience("camp-a")).toEqual({ ids: [inA], count: 1 })
      expect((await audience("camp-b")).ids).not.toContain(inA)
      expect((await audience("camp-b")).ids).toContain(inB)
      expect(await audience(null)).toEqual({ ids: [noCampaign], count: 1 })
    }))

  test("several clicks of the ad list the contact once", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-repeat")
      const repeat = await w.contactWith([
        { provider: "meta", adId: "9" },
        { provider: "meta", adId: "9" },
        { provider: "meta", adId: "9", occurredAt: AT_FROM },
      ])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "meta", adKey: "9" }),
        ]),
      ).toEqual({ ids: [repeat], count: 1 })
    }))

  test("time range: from inclusive, to exclusive", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-range")
      const atFrom = await w.contactWith([
        { provider: "meta", adId: "9", occurredAt: AT_FROM },
      ])
      await w.contactWith([{ provider: "meta", adId: "9", occurredAt: AT_TO }])
      await w.contactWith([
        {
          provider: "meta",
          adId: "9",
          occurredAt: new Date(AT_FROM.getTime() - 1),
        },
      ])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "meta", adKey: "9" }),
        ]),
      ).toEqual({ ids: [atFrom], count: 1 })
    }))

  test("every constraint holds on the same click", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-same-click")
      // The ad was clicked out of range, another ad in range: no match.
      await w.contactWith([
        { provider: "meta", adId: "9", occurredAt: AT_TO },
        { provider: "meta", adId: "8" },
      ])
      // The ad on another channel, the range on this one: no match.
      await w.contactWith([
        { provider: "meta", adId: "9", channel: "instagram" },
        { provider: "meta", adId: "8", channel: "messenger" },
      ])
      const exact = await w.contactWith([
        { provider: "meta", adId: "9", channel: "messenger" },
      ])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "meta", adKey: "9", channel: "messenger" }),
        ]),
      ).toEqual({ ids: [exact], count: 1 })
    }))

  test("inbox scope: only clicks that reached the inboxes", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-inbox")
      const onPage = await w.contactWith([
        { provider: "google", adGroupId: "1", adId: "2" },
      ])
      const onZalo = await w.contactWith(
        [{ provider: "google", adGroupId: "1", adId: "2" }],
        w.zaloInbox,
      )
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "google", adKey: "1~2", inboxIds: [w.zaloInbox] }),
        ]),
      ).toEqual({ ids: [onZalo], count: 1 })
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({
            network: "google",
            adKey: "1~2",
            inboxIds: [w.zaloInbox, w.pageInbox],
          }),
        ]),
      ).toEqual({ ids: sorted(onPage, onZalo), count: 2 })
    }))

  test("another workspace's clicks and inboxes never match", () =>
    run(async (tx) => {
      const mine = await seedWorld(tx, "clicked-ad-tenant-a")
      const other = await seedWorld(tx, "clicked-ad-tenant-b")
      await other.contactWith([{ provider: "meta", adId: "9" }])
      const myContact = await mine.contactWith([
        { provider: "meta", adId: "9" },
      ])
      expect(
        await listAndCount(tx, mine.workspaceId, [
          clicked({ network: "meta", adKey: "9" }),
        ]),
      ).toEqual({ ids: [myContact], count: 1 })
      expect(
        await listAndCount(tx, mine.workspaceId, [
          clicked({
            network: "meta",
            adKey: "9",
            inboxIds: [other.pageInbox],
          }),
        ]),
      ).toEqual({ ids: [], count: 0 })
    }))

  test("a malformed selector matches nobody, even in an AND group", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-malformed")
      await w.contactWith([{ provider: "meta", adId: "9" }])
      expect(
        await listAndCount(tx, w.workspaceId, [
          clicked({ network: "google", adKey: "no-group" }),
        ]),
      ).toEqual({ ids: [], count: 0 })
      expect(
        await listAndCount(tx, w.workspaceId, [
          {
            field: "clickedAd",
            operator: "in",
            adClick: { network: "meta", adKey: "9" },
          },
        ]),
      ).toEqual({ ids: [], count: 0 })
    }))

  test("an old numeric condition still reads the activity store", () =>
    run(async (tx) => {
      const w = await seedWorld(tx, "clicked-ad-legacy")
      // A click with no activity row: the numeric condition does not see it.
      await w.contactWith([{ provider: "meta", adId: "9" }])
      expect(
        await listAndCount(tx, w.workspaceId, [
          { field: "clickedAd", operator: "in", value: ["9"] },
        ]),
      ).toEqual({ ids: [], count: 0 })
    }))
})
