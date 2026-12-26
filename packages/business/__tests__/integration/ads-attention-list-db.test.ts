// @vitest-environment node

/**
 * `ads.listAttention` (`listAttention`) against a real Postgres: what a caller
 * sees (account lifecycle, account-level suppression), the names joined from
 * the stored inventory, the filters, and keyset pages that neither skip nor
 * repeat an item, ties on `openedAt` included. Commits for real, so every test
 * deletes its workspace afterwards.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  type AdsAttentionKind,
  type AdvertisingAccountLifecycle,
  type AdvertisingNetwork,
} from "@chatbotx.io/database/partials"
import {
  adsAttentionItemModel,
  advertisingAccountModel,
  advertisingAdModel,
  advertisingAdSetModel,
  advertisingCampaignModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test } from "vitest"
import { listAttention } from "../../src/ads-attention/list"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const T0 = new Date("2026-12-20T10:00:00Z")
const minutes = (count: number) => new Date(T0.getTime() + count * 60_000)

const createdWorkspaces: { workspaceId: string; ownerId: string }[] = []

async function seedWorkspace(): Promise<string> {
  const suffix = crypto.randomUUID()
  const [owner] = await db
    .insert(userModel)
    .values({ email: `ads-attention-list-${suffix}@example.test` })
    .returning({ id: userModel.id })
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: `ads-attention-list-${suffix}`, ownerId: owner?.id ?? "" })
    .returning({ id: workspaceModel.id })
  const seeded = { workspaceId: workspace?.id ?? "", ownerId: owner?.id ?? "" }
  createdWorkspaces.push(seeded)
  return seeded.workspaceId
}

async function seedAccount(input: {
  workspaceId: string
  accountKey: string
  network?: AdvertisingNetwork
  lifecycle?: AdvertisingAccountLifecycle
  name?: string
}): Promise<string> {
  const [account] = await db
    .insert(advertisingAccountModel)
    .values({
      workspaceId: input.workspaceId,
      network: input.network ?? "meta",
      accountKey: input.accountKey,
      name: input.name ?? null,
      lifecycle: input.lifecycle ?? "active",
      providerStatus: "1",
    })
    .returning({ id: advertisingAccountModel.id })
  return account?.id ?? ""
}

/** One campaign, ad set and ad with names, so object items can show them. */
async function seedObjects(input: {
  workspaceId: string
  accountId: string
}): Promise<void> {
  const [campaign] = await db
    .insert(advertisingCampaignModel)
    .values({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.accountId,
      campaignKey: "c1",
      name: "Summer campaign",
    })
    .returning({ id: advertisingCampaignModel.id })
  const [adSet] = await db
    .insert(advertisingAdSetModel)
    .values({
      workspaceId: input.workspaceId,
      advertisingAccountId: input.accountId,
      advertisingCampaignId: campaign?.id ?? "",
      adSetKey: "s1",
      campaignKey: "c1",
      name: "Women 25-34",
    })
    .returning({ id: advertisingAdSetModel.id })
  await db.insert(advertisingAdModel).values({
    workspaceId: input.workspaceId,
    network: "meta",
    adKey: "a1",
    advertisingAccountId: input.accountId,
    advertisingCampaignId: campaign?.id ?? "",
    advertisingAdSetId: adSet?.id ?? "",
    campaignKey: "c1",
    adSetKey: "s1",
    name: "Summer sale - video",
  })
}

async function seedItem(input: {
  workspaceId: string
  adAccountKey: string
  subjectKey?: string
  kind: AdsAttentionKind
  openedAt: Date
  network?: AdvertisingNetwork
  state?: "open" | "resolved"
  reasonCode?: string
}): Promise<string> {
  const state = input.state ?? "open"
  const [item] = await db
    .insert(adsAttentionItemModel)
    .values({
      workspaceId: input.workspaceId,
      network: input.network ?? "meta",
      adAccountKey: input.adAccountKey,
      subjectKey: input.subjectKey ?? ADS_ATTENTION_ACCOUNT_SUBJECT,
      kind: input.kind,
      state,
      episodeId: createId(),
      revision: 1,
      reasonCode: input.reasonCode ?? null,
      openedAt: input.openedAt,
      lastObservedAt: input.openedAt,
      resolvedAt: state === "resolved" ? input.openedAt : null,
    })
    .returning({ id: adsAttentionItemModel.id })
  return item?.id ?? ""
}

const listAll = async (workspaceId: string, limit: number) => {
  const pages: string[][] = []
  let cursor: string | undefined
  do {
    const page = await listAttention({ workspaceId, limit, cursor })
    pages.push(page.data.map((item) => item.id))
    cursor = page.nextCursor ?? undefined
  } while (cursor && pages.length < 50)
  return pages
}

afterEach(async () => {
  for (const { workspaceId, ownerId } of createdWorkspaces.splice(0)) {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  }
})

describe.skipIf(!realDatabaseUrl())("ads attention list", () => {
  test("an active account shows its account and object items newest first, with the stored names", async () => {
    const workspaceId = await seedWorkspace()
    const accountId = await seedAccount({
      workspaceId,
      accountKey: "act_1",
      name: "Shop main account",
    })
    await seedObjects({ workspaceId, accountId })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      kind: "billingWarning",
      reasonCode: "3",
      openedAt: minutes(0),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      subjectKey: "campaign:c1",
      kind: "deliveryIssue",
      openedAt: minutes(1),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      subjectKey: "adSet:s1",
      kind: "deliveryIssue",
      openedAt: minutes(2),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      subjectKey: "ad:a1",
      kind: "rejected",
      reasonCode: "DISAPPROVED",
      openedAt: minutes(3),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      subjectKey: "ad:not-stored",
      kind: "rejected",
      openedAt: minutes(4),
    })

    const { data, nextCursor } = await listAttention({ workspaceId })

    expect(nextCursor).toBeNull()
    expect(
      data.map((item) => [
        item.subject.level,
        item.subject.key,
        item.subject.name,
      ]),
    ).toEqual([
      ["ad", "not-stored", null],
      ["ad", "a1", "Summer sale - video"],
      ["adSet", "s1", "Women 25-34"],
      ["campaign", "c1", "Summer campaign"],
      ["account", "act_1", "Shop main account"],
    ])
    expect(data[1]).toMatchObject({
      kind: "rejected",
      network: "meta",
      adAccountId: "act_1",
      adAccountName: "Shop main account",
      reasonCode: "DISAPPROVED",
      openedAt: minutes(3).toISOString(),
      fixUrl: null,
    })
  })

  test("an open accountUnavailable or reconnect hides the account's object items; a resolved one does not", async () => {
    const workspaceId = await seedWorkspace()
    for (const accountKey of [
      "act_unavailable",
      "act_reconnect",
      "act_resolved",
    ]) {
      await seedAccount({ workspaceId, accountKey })
      await seedItem({
        workspaceId,
        adAccountKey: accountKey,
        subjectKey: "ad:a1",
        kind: "rejected",
        openedAt: minutes(5),
      })
      await seedItem({
        workspaceId,
        adAccountKey: accountKey,
        kind: "syncFailing",
        openedAt: minutes(1),
      })
    }
    await seedItem({
      workspaceId,
      adAccountKey: "act_unavailable",
      kind: "accountUnavailable",
      openedAt: minutes(0),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_reconnect",
      kind: "reconnect",
      openedAt: minutes(0),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_resolved",
      kind: "accountUnavailable",
      state: "resolved",
      openedAt: minutes(0),
    })

    const { data } = await listAttention({ workspaceId })
    const seen = data.map(
      (item) => `${item.adAccountId}|${item.subject.level}|${item.kind}`,
    )

    expect(seen.sort()).toEqual(
      [
        "act_reconnect|account|reconnect",
        "act_reconnect|account|syncFailing",
        "act_resolved|account|syncFailing",
        "act_resolved|ad|rejected",
        "act_unavailable|account|accountUnavailable",
        "act_unavailable|account|syncFailing",
      ].sort(),
    )
  })

  test("not selected, deleted, tombstoned and missing accounts show nothing; access lost shows only reconnect", async () => {
    const workspaceId = await seedWorkspace()
    await seedAccount({
      workspaceId,
      accountKey: "act_unselected",
      lifecycle: "notSelected",
    })
    await seedAccount({
      workspaceId,
      accountKey: "act_deleted",
      lifecycle: "deleted",
    })
    await seedAccount({
      workspaceId,
      accountKey: "act_lost",
      lifecycle: "accessLost",
    })
    const tombstonedId = await seedAccount({
      workspaceId,
      accountKey: "act_tombstoned",
    })
    await db
      .update(advertisingAccountModel)
      .set({ tombstonedAt: minutes(0) })
      .where(eq(advertisingAccountModel.id, tombstonedId))
    for (const accountKey of [
      "act_unselected",
      "act_deleted",
      "act_lost",
      "act_tombstoned",
      "act_missing",
    ]) {
      await seedItem({
        workspaceId,
        adAccountKey: accountKey,
        kind: "reconnect",
        openedAt: minutes(0),
      })
      await seedItem({
        workspaceId,
        adAccountKey: accountKey,
        kind: "billingWarning",
        openedAt: minutes(1),
      })
    }

    const { data } = await listAttention({ workspaceId })

    expect(data.map((item) => `${item.adAccountId}|${item.kind}`)).toEqual([
      "act_lost|reconnect",
    ])
  })

  test("filters by network, ad account and kind", async () => {
    const workspaceId = await seedWorkspace()
    await seedAccount({ workspaceId, accountKey: "act_1" })
    await seedAccount({ workspaceId, accountKey: "123", network: "google" })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      kind: "billingWarning",
      openedAt: minutes(0),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "act_1",
      subjectKey: "ad:a1",
      kind: "rejected",
      openedAt: minutes(1),
    })
    await seedItem({
      workspaceId,
      adAccountKey: "123",
      network: "google",
      subjectKey: "ad:7~8",
      kind: "rejected",
      openedAt: minutes(2),
    })

    const byNetwork = await listAttention({ workspaceId, network: "google" })
    const byAccount = await listAttention({ workspaceId, adAccountId: "act_1" })
    const byKind = await listAttention({ workspaceId, kind: "rejected" })

    expect(byNetwork.data.map((item) => item.subject.key)).toEqual(["7~8"])
    expect(byAccount.data.map((item) => item.kind)).toEqual([
      "rejected",
      "billingWarning",
    ])
    expect(byKind.data.map((item) => item.adAccountId)).toEqual([
      "123",
      "act_1",
    ])
  })

  test("keyset pages cover every item once, ties on openedAt included", async () => {
    const workspaceId = await seedWorkspace()
    await seedAccount({ workspaceId, accountKey: "act_1" })
    const ids: string[] = []
    for (let index = 0; index < 7; index += 1) {
      ids.push(
        await seedItem({
          workspaceId,
          adAccountKey: "act_1",
          subjectKey: `ad:a${index}`,
          kind: "rejected",
          // Pairs share a time: the id breaks the tie.
          openedAt: minutes(Math.floor(index / 2)),
        }),
      )
    }

    const pages = await listAll(workspaceId, 2)

    expect(pages.map((page) => page.length)).toEqual([2, 2, 2, 1])
    expect(pages.flat()).toHaveLength(7)
    expect(new Set(pages.flat())).toEqual(new Set(ids))
  })

  test("a forged cursor is an invalidCursor error, never a database error", async () => {
    const workspaceId = await seedWorkspace()
    const forged = Buffer.from(
      JSON.stringify({ v: 1, openedAt: "not a time", id: "1" }),
    ).toString("base64url")

    await expect(
      listAttention({ workspaceId, cursor: forged }),
    ).rejects.toMatchObject({
      code: "invalidCursor",
    })
    await expect(
      listAttention({ workspaceId, cursor: "%%%" }),
    ).rejects.toMatchObject({
      code: "invalidCursor",
    })
  })
})
