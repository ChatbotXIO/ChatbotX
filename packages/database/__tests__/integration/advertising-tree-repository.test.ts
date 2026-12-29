// @vitest-environment node

/**
 * The Campaigns tree's reads (Stage 3 PR 2) against a real PostgreSQL: scoping
 * to the workspace, the presence rules (unlisted vs deleted), search escaping,
 * stable paging with empty values last, parent filters, child counts and the
 * account selection. Every case runs in a rolled-back transaction. Skipped
 * unless `DATABASE_URL` points at a database with the `Advertising*` tables.
 */

import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import {
  advertisingTreeRepository,
  type TreeListInput,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const SEEN = new Date("2026-12-20T10:00:00Z")

const seedAccount = async (
  tx: Tx,
  workspaceId: string,
  input: {
    accountKey: string
    network?: "meta" | "google" | "tiktok"
    lifecycle?: "active" | "accessLost" | "notSelected" | "deleted"
    tombstonedAt?: Date
  },
) => {
  const [account] = await tx
    .insert(schema.advertisingAccountModel)
    .values({
      workspaceId,
      network: input.network ?? "meta",
      accountKey: input.accountKey,
      name: `Account ${input.accountKey}`,
      currency: "USD",
      timezone: "Asia/Ho_Chi_Minh",
      lifecycle: input.lifecycle ?? "active",
      tombstonedAt: input.tombstonedAt ?? null,
    })
    .returning({ id: schema.advertisingAccountModel.id })
  return account?.id as string
}

const seedCampaign = async (
  tx: Tx,
  input: {
    workspaceId: string
    accountId: string
    key: string
    name: string | null
    status?: (typeof schema.advertisingCampaignModel.$inferInsert)["status"]
    tombstonedAt?: Date
    dailyBudget?: string
  },
) => {
  const [campaign] = await tx
    .insert(schema.advertisingCampaignModel)
    .values({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.accountId,
      campaignKey: input.key,
      name: input.name,
      status: input.status ?? "active",
      tombstonedAt: input.tombstonedAt ?? null,
      dailyBudget: input.dailyBudget ?? null,
      lastSeenAt: SEEN,
    })
    .returning({ id: schema.advertisingCampaignModel.id })
  return campaign?.id as string
}

const seedAdSet = async (
  tx: Tx,
  input: {
    workspaceId: string
    accountId: string
    campaignId: string
    campaignKey: string
    key: string
    status?: (typeof schema.advertisingAdSetModel.$inferInsert)["status"]
  },
) => {
  const [adSet] = await tx
    .insert(schema.advertisingAdSetModel)
    .values({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.accountId,
      advertisingCampaignId: input.campaignId,
      campaignKey: input.campaignKey,
      adSetKey: input.key,
      name: `Ad set ${input.key}`,
      status: input.status ?? "active",
    })
    .returning({ id: schema.advertisingAdSetModel.id })
  return adSet?.id as string
}

const seedAd = async (
  tx: Tx,
  input: {
    workspaceId: string
    accountId: string
    campaignId: string
    campaignKey: string
    adSetId: string
    adSetKey: string
    key: string
    status?: (typeof schema.advertisingAdModel.$inferInsert)["status"]
  },
) => {
  await tx.insert(schema.advertisingAdModel).values({
    workspaceId: input.workspaceId,
    network: "meta",
    adKey: input.key,
    advertisingAccountId: input.accountId,
    advertisingCampaignId: input.campaignId,
    advertisingAdSetId: input.adSetId,
    campaignKey: input.campaignKey,
    adSetKey: input.adSetKey,
    name: `Ad ${input.key}`,
    status: input.status ?? "active",
  })
}

const query = (
  workspaceId: string,
  over: Partial<TreeListInput> = {},
): TreeListInput => ({
  workspaceId,
  level: "campaign",
  parentId: null,
  search: null,
  networks: ["meta", "google", "tiktok"],
  accountScope: {},
  adAccountKey: null,
  status: "any",
  presence: "notDeleted",
  sort: "name",
  direction: "asc",
  limit: 100,
  offset: 0,
  ...over,
})

const keysOf = (rows: { key: string }[]) => rows.map((row) => row.key)

const seedWorkspace = (tx: Tx, suffix: string) =>
  seedOwnerWorkspace(tx, { prefix: "ads-tree", suffix })

describe.skipIf(!realDatabaseUrl())("advertising tree repository", () => {
  test("lists only the workspace's own objects", () =>
    withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx, `a${Date.now()}`)
      const other = await seedWorkspace(tx, `b${Date.now()}`)
      const myAccount = await seedAccount(tx, mine.workspaceId, {
        accountKey: "act_1",
      })
      const otherAccount = await seedAccount(tx, other.workspaceId, {
        accountKey: "act_1",
      })
      await seedCampaign(tx, {
        workspaceId: mine.workspaceId,
        accountId: myAccount,
        key: "c1",
        name: "Mine",
      })
      await seedCampaign(tx, {
        workspaceId: other.workspaceId,
        accountId: otherAccount,
        key: "c9",
        name: "Theirs",
      })

      const { rows, total } = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId),
        tx,
      )

      expect(keysOf(rows)).toEqual(["c1"])
      expect(total).toBe(1)
    }))

  test("unlisted shows by default as 'no longer listed' and deleted only when asked", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `p${Date.now()}`)
      const accountId = await seedAccount(tx, workspaceId, {
        accountKey: "act_1",
      })
      const base = { workspaceId, accountId }
      await seedCampaign(tx, { ...base, key: "listed", name: "Listed" })
      await seedCampaign(tx, {
        ...base,
        key: "gone",
        name: "Gone",
        status: "unlisted",
        tombstonedAt: SEEN,
      })
      await seedCampaign(tx, {
        ...base,
        key: "deleted",
        name: "Deleted",
        status: "deleted",
      })
      // A deleted object that was then tombstoned keeps the network's word.
      await seedCampaign(tx, {
        ...base,
        key: "deleted-gone",
        name: "Deleted gone",
        status: "deleted",
        tombstonedAt: SEEN,
      })
      const keysFor = async (over: Partial<TreeListInput>) =>
        keysOf(
          (
            await advertisingTreeRepository.listLevel(
              query(workspaceId, over),
              tx,
            )
          ).rows,
        ).sort()

      expect(await keysFor({})).toEqual(["gone", "listed"])
      expect(await keysFor({ presence: "listed" })).toEqual(["listed"])
      expect(await keysFor({ presence: "unlisted" })).toEqual(["gone"])
      expect(await keysFor({ presence: "deleted" })).toEqual([
        "deleted",
        "deleted-gone",
      ])
      expect(await keysFor({ presence: "all" })).toEqual([
        "deleted",
        "deleted-gone",
        "gone",
        "listed",
      ])
    }))

  test("a search matches part of a name in any case or an exact id, and % and _ are not wildcards", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `s${Date.now()}`)
      const accountId = await seedAccount(tx, workspaceId, {
        accountKey: "act_1",
      })
      const base = { workspaceId, accountId }
      await seedCampaign(tx, { ...base, key: "1", name: "Summer Sale" })
      await seedCampaign(tx, { ...base, key: "2", name: "50% off_today" })
      await seedCampaign(tx, {
        ...base,
        key: "3",
        name: "50 percent offXtoday",
      })
      await seedCampaign(tx, { ...base, key: "120212345", name: "Other" })
      const search = async (text: string) =>
        keysOf(
          (
            await advertisingTreeRepository.listLevel(
              query(workspaceId, { search: text }),
              tx,
            )
          ).rows,
        ).sort()

      expect(await search("summer")).toEqual(["1"])
      expect(await search("120212345")).toEqual(["120212345"])
      expect(await search("%")).toEqual(["2"])
      expect(await search("off_today")).toEqual(["2"])
      expect(await search("12021")).toEqual([])
    }))

  test("pages are disjoint and stable, empty values come last and the total counts every match", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `g${Date.now()}`)
      const accountId = await seedAccount(tx, workspaceId, {
        accountKey: "act_1",
      })
      const base = { workspaceId, accountId }
      // Equal budgets tie: only our id orders them.
      await seedCampaign(tx, {
        ...base,
        key: "a",
        name: "A",
        dailyBudget: "10",
      })
      await seedCampaign(tx, {
        ...base,
        key: "b",
        name: "B",
        dailyBudget: "10",
      })
      await seedCampaign(tx, { ...base, key: "c", name: "C", dailyBudget: "5" })
      await seedCampaign(tx, { ...base, key: "d", name: "D" })
      const page = async (offset: number, direction: "asc" | "desc") =>
        advertisingTreeRepository.listLevel(
          query(workspaceId, {
            sort: "dailyBudget",
            direction,
            limit: 2,
            offset,
          }),
          tx,
        )

      const ascFirst = await page(0, "asc")
      const ascSecond = await page(2, "asc")
      const descFirst = await page(0, "desc")

      expect(keysOf(ascFirst.rows)).toEqual(["c", "a"])
      expect(keysOf(ascSecond.rows)).toEqual(["b", "d"])
      expect(ascFirst.total).toBe(4)
      // Descending still ends with the row that has no budget.
      expect(keysOf(descFirst.rows)).toEqual(["a", "b"])
      expect(keysOf((await page(2, "desc")).rows)).toEqual(["c", "d"])
    }))

  test("a parent lists its own children; the id of another workspace's parent lists nothing", () =>
    withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx, `m${Date.now()}`)
      const other = await seedWorkspace(tx, `o${Date.now()}`)
      const myAccount = await seedAccount(tx, mine.workspaceId, {
        accountKey: "act_1",
      })
      const otherAccount = await seedAccount(tx, other.workspaceId, {
        accountKey: "act_2",
      })
      const campaignId = await seedCampaign(tx, {
        workspaceId: mine.workspaceId,
        accountId: myAccount,
        key: "c1",
        name: "C1",
      })
      const otherCampaignId = await seedCampaign(tx, {
        workspaceId: other.workspaceId,
        accountId: otherAccount,
        key: "c9",
        name: "C9",
      })
      for (const [workspaceId, accountId, parent, key] of [
        [mine.workspaceId, myAccount, campaignId, "s1"],
        [other.workspaceId, otherAccount, otherCampaignId, "s9"],
      ] as const) {
        await seedAdSet(tx, {
          workspaceId,
          accountId,
          campaignId: parent,
          campaignKey: key === "s1" ? "c1" : "c9",
          key,
        })
      }

      const own = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "adSet", parentId: campaignId }),
        tx,
      )
      const foreign = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "adSet", parentId: otherCampaignId }),
        tx,
      )

      expect(keysOf(own.rows)).toEqual(["s1"])
      expect(foreign.rows).toEqual([])
      expect(foreign.total).toBe(0)
    }))

  test("child counts include what the default opening lists (unlisted yes, deleted no)", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `n${Date.now()}`)
      const accountId = await seedAccount(tx, workspaceId, {
        accountKey: "act_1",
      })
      const campaignId = await seedCampaign(tx, {
        workspaceId,
        accountId,
        key: "c1",
        name: "C1",
      })
      const emptyCampaignId = await seedCampaign(tx, {
        workspaceId,
        accountId,
        key: "c2",
        name: "C2",
      })
      const adSetId = await seedAdSet(tx, {
        workspaceId,
        accountId,
        campaignId,
        campaignKey: "c1",
        key: "s1",
      })
      await seedAdSet(tx, {
        workspaceId,
        accountId,
        campaignId,
        campaignKey: "c1",
        key: "s2",
        status: "unlisted",
      })
      await seedAdSet(tx, {
        workspaceId,
        accountId,
        campaignId,
        campaignKey: "c1",
        key: "s3",
        status: "deleted",
      })
      for (const [key, status] of [
        ["a1", "active"],
        ["a2", "unlisted"],
        ["a3", "deleted"],
      ] as const) {
        await seedAd(tx, {
          workspaceId,
          accountId,
          campaignId,
          campaignKey: "c1",
          adSetId,
          adSetKey: "s1",
          key,
          status,
        })
      }

      const campaignCounts = await advertisingTreeRepository.countChildren(
        {
          workspaceId,
          level: "campaign",
          parents: [
            { id: campaignId, accountId },
            { id: emptyCampaignId, accountId },
          ],
        },
        tx,
      )
      const adSetCounts = await advertisingTreeRepository.countChildren(
        {
          workspaceId,
          level: "adSet",
          parents: [{ id: adSetId, accountId }],
        },
        tx,
      )

      expect(campaignCounts.get(campaignId)).toEqual({ adSets: 2, ads: 2 })
      expect(campaignCounts.get(emptyCampaignId)).toEqual({ adSets: 0, ads: 0 })
      expect(adSetCounts.get(adSetId)).toEqual({ adSets: 0, ads: 2 })
    }))

  test("the children of one object are counted by the network's own keys, in its account and workspace only", () =>
    withRolledBackTransaction(db, async (tx) => {
      const suffix = `k${Date.now()}`
      const mine = await seedWorkspace(tx, suffix)
      const other = await seedWorkspace(tx, `${suffix}o`)
      const accountId = await seedAccount(tx, mine.workspaceId, {
        accountKey: "act_1",
      })
      const otherAccountId = await seedAccount(tx, other.workspaceId, {
        accountKey: "act_1",
      })
      for (const [workspaceId, account] of [
        [mine.workspaceId, accountId],
        [other.workspaceId, otherAccountId],
      ] as const) {
        const campaignId = await seedCampaign(tx, {
          workspaceId,
          accountId: account,
          key: "c1",
          name: "C1",
        })
        const adSetId = await seedAdSet(tx, {
          workspaceId,
          accountId: account,
          campaignId,
          campaignKey: "c1",
          key: "s1",
        })
        for (const [key, status] of [
          ["a1", "active"],
          ["a2", "deleted"],
        ] as const) {
          await seedAd(tx, {
            workspaceId,
            accountId: account,
            campaignId,
            campaignKey: "c1",
            adSetId,
            adSetKey: "s1",
            key: `${workspaceId}-${key}`,
            status,
          })
        }
      }
      const count = (level: "campaign" | "adSet" | "ad", key: string) =>
        advertisingTreeRepository.countChildrenOfObject(
          {
            workspaceId: mine.workspaceId,
            network: "meta",
            accountKey: "act_1",
            level,
            key,
          },
          tx,
        )

      // Another workspace's rows under the same keys never count; a deleted ad does not.
      expect(await count("campaign", "c1")).toEqual({ adSets: 1, ads: 1 })
      expect(await count("adSet", "s1")).toEqual({ adSets: 0, ads: 1 })
      expect(await count("ad", "a1")).toEqual({ adSets: 0, ads: 0 })
      expect(await count("campaign", "unknown")).toEqual({ adSets: 0, ads: 0 })
      expect(
        await advertisingTreeRepository.countChildrenOfObject(
          {
            workspaceId: mine.workspaceId,
            network: "meta",
            accountKey: "act_other",
            level: "campaign",
            key: "c1",
          },
          tx,
        ),
      ).toEqual({ adSets: 0, ads: 0 })
    }))

  test("the workspace's account choice narrows a network and a deleted or tombstoned account is never listed", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `c${Date.now()}`)
      const chosen = await seedAccount(tx, workspaceId, { accountKey: "act_1" })
      const notChosen = await seedAccount(tx, workspaceId, {
        accountKey: "act_2",
        // Stale: the lifecycle only catches up at the next discovery.
        lifecycle: "active",
      })
      const gone = await seedAccount(tx, workspaceId, {
        accountKey: "act_3",
        lifecycle: "deleted",
      })
      const tombstoned = await seedAccount(tx, workspaceId, {
        accountKey: "act_4",
        tombstonedAt: SEEN,
      })
      const google = await seedAccount(tx, workspaceId, {
        accountKey: "111",
        network: "google",
      })
      for (const [accountId, key] of [
        [chosen, "c-chosen"],
        [notChosen, "c-not-chosen"],
        [gone, "c-gone"],
        [tombstoned, "c-tombstoned"],
        [google, "c-google"],
      ] as const) {
        await seedCampaign(tx, { workspaceId, accountId, key, name: key })
      }

      const narrowed = await advertisingTreeRepository.listLevel(
        query(workspaceId, { accountScope: { meta: ["act_1"] } }),
        tx,
      )
      const everyMetaAccount = await advertisingTreeRepository.listLevel(
        query(workspaceId),
        tx,
      )
      const accounts = await advertisingTreeRepository.listTreeAccounts(
        {
          workspaceId,
          networks: ["meta", "google"],
          accountScope: { meta: ["act_1"] },
        },
        tx,
      )

      expect(keysOf(narrowed.rows).sort()).toEqual(["c-chosen", "c-google"])
      expect(keysOf(everyMetaAccount.rows).sort()).toEqual([
        "c-chosen",
        "c-google",
        "c-not-chosen",
      ])
      expect(accounts.map((account) => account.accountKey).sort()).toEqual([
        "111",
        "act_1",
      ])
    }))

  test("a network the caller may not see is not listed", () =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx, `h${Date.now()}`)
      const metaAccount = await seedAccount(tx, workspaceId, {
        accountKey: "act_1",
      })
      const googleAccount = await seedAccount(tx, workspaceId, {
        accountKey: "111",
        network: "google",
      })
      await seedCampaign(tx, {
        workspaceId,
        accountId: metaAccount,
        key: "m",
        name: "M",
      })
      await seedCampaign(tx, {
        workspaceId,
        accountId: googleAccount,
        key: "g",
        name: "G",
      })

      const { rows } = await advertisingTreeRepository.listLevel(
        query(workspaceId, { networks: ["meta"] }),
        tx,
      )

      expect(keysOf(rows)).toEqual(["m"])
    }))

  test("one object by id carries the ids of the campaign and ad set above it and its account status", () =>
    withRolledBackTransaction(db, async (tx) => {
      const mine = await seedWorkspace(tx, `e${Date.now()}`)
      const other = await seedWorkspace(tx, `f${Date.now()}`)
      const accountId = await seedAccount(tx, mine.workspaceId, {
        accountKey: "act_1",
      })
      const campaignId = await seedCampaign(tx, {
        workspaceId: mine.workspaceId,
        accountId,
        key: "c1",
        name: "Camp",
        status: "paused",
      })
      const adSetId = await seedAdSet(tx, {
        workspaceId: mine.workspaceId,
        accountId,
        campaignId,
        campaignKey: "c1",
        key: "s1",
      })
      await seedAd(tx, {
        workspaceId: mine.workspaceId,
        accountId,
        campaignId,
        campaignKey: "c1",
        adSetId,
        adSetKey: "s1",
        key: "a1",
      })
      const ads = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "ad" }),
        tx,
      )
      const adId = ads.rows[0]?.id as string

      const found = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, {
          level: "ad",
          entityId: adId,
          status: "any",
          presence: "all",
          limit: 1,
        }),
        tx,
      )
      expect(found.rows).toHaveLength(1)
      expect(found.rows[0]).toMatchObject({
        key: "a1",
        campaignId,
        adSetId,
        account: { status: "other", lifecycle: "active" },
      })
      const adSet = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "adSet", entityId: adSetId }),
        tx,
      )
      expect(adSet.rows[0]).toMatchObject({ campaignId, adSetId: null })
      const campaign = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "campaign", entityId: campaignId }),
        tx,
      )
      expect(campaign.rows[0]).toMatchObject({
        campaignId: null,
        adSetId: null,
        status: "paused",
      })

      // An id of another workspace, or of another level, finds nothing.
      const crossWorkspace = await advertisingTreeRepository.listLevel(
        query(other.workspaceId, { level: "ad", entityId: adId }),
        tx,
      )
      expect(crossWorkspace.rows).toEqual([])
      const wrongLevel = await advertisingTreeRepository.listLevel(
        query(mine.workspaceId, { level: "campaign", entityId: adId }),
        tx,
      )
      expect(wrongLevel.rows.map((row) => row.key)).not.toContain("a1")
    }))
})
