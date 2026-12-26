import type { AttentionItem } from "@chatbotx.io/business/ads-attention/schema"
import { describe, expect, test } from "vitest"
import {
  attentionLevelKey,
  attentionReasonKey,
  groupAccountBanners,
  sortBySeverity,
} from "@/features/ads/lib/attention-copy"

const item = (overrides: Partial<AttentionItem>): AttentionItem => ({
  id: "1",
  kind: "rejected",
  network: "meta",
  adAccountId: "act_1",
  adAccountName: "Shop A",
  subject: { level: "ad", key: "a1", name: "Red dress" },
  reasonCode: null,
  openedAt: "2026-12-26T10:00:00.000Z",
  episodeId: "11",
  fixUrl: null,
  ...overrides,
})

describe("attentionReasonKey", () => {
  test("a stored account code gets its own sentence, any other code its kind's", () => {
    expect(
      attentionReasonKey({ kind: "accountUnavailable", reasonCode: "2" }),
    ).toBe("ads.attention.reasons.metaDisabled")
    expect(
      attentionReasonKey({ kind: "accountUnavailable", reasonCode: "CLOSED" }),
    ).toBe("ads.attention.reasons.closed")
    expect(
      attentionReasonKey({
        kind: "billingWarning",
        reasonCode: "adsPendingBilling",
      }),
    ).toBe("ads.attention.reasons.adsPendingBilling")
    // A code of another kind never borrows its sentence.
    expect(
      attentionReasonKey({ kind: "billingWarning", reasonCode: "2" }),
    ).toBe("ads.attention.reasons.billingWarning")
    expect(
      attentionReasonKey({ kind: "deliveryIssue", reasonCode: "1487534" }),
    ).toBe("ads.attention.reasons.deliveryIssue")
    expect(attentionReasonKey({ kind: "syncFailing", reasonCode: null })).toBe(
      "ads.attention.reasons.syncFailing",
    )
  })
})

test("Google calls an ad set an ad group", () => {
  expect(attentionLevelKey("adSet", "google")).toBe(
    "ads.attention.levels.adGroup",
  )
  expect(attentionLevelKey("adSet", "meta")).toBe("ads.attention.levels.adSet")
})

test("sortBySeverity puts the most urgent kind first, then the newest", () => {
  const sorted = sortBySeverity([
    item({ id: "sync", kind: "syncFailing" }),
    item({ id: "old", kind: "rejected", openedAt: "2026-12-20T00:00:00Z" }),
    item({ id: "new", kind: "rejected", openedAt: "2026-12-25T00:00:00Z" }),
    item({ id: "reconnect", kind: "reconnect" }),
  ])
  expect(sorted.map((entry) => entry.id)).toEqual([
    "reconnect",
    "new",
    "old",
    "sync",
  ])
})

describe("groupAccountBanners", () => {
  const account = {
    subject: { level: "account", key: "act_1", name: null },
  } as const

  test("one banner per account, most urgent account first; reconnect cannot be hidden", () => {
    const banners = groupAccountBanners([
      item({
        ...account,
        id: "b",
        kind: "billingWarning",
        adAccountId: "act_2",
        adAccountName: null,
        episodeId: "20",
      }),
      item({ ...account, id: "r", kind: "reconnect", episodeId: "30" }),
      item({ ...account, id: "p", kind: "paymentBlocker", episodeId: "31" }),
    ])
    expect(banners.map((banner) => banner.key)).toEqual([
      "meta:act_1",
      "meta:act_2",
    ])
    expect(banners[0]?.items.map((entry) => entry.kind)).toEqual([
      "reconnect",
      "paymentBlocker",
    ])
    expect(banners[0]?.isDismissable).toBe(false)
    expect(banners[1]?.isDismissable).toBe(true)
    expect(banners[1]?.adAccountName).toBeNull()
  })

  test("the same account id on two networks gets two banners", () => {
    const banners = groupAccountBanners([
      item({ ...account, kind: "accountUnavailable" }),
      item({
        ...account,
        id: "2",
        kind: "accountUnavailable",
        network: "google",
      }),
    ])
    expect(banners).toHaveLength(2)
  })

  test("a reopened item changes the dismiss key, so a hidden banner comes back", () => {
    const [before] = groupAccountBanners([
      item({ ...account, kind: "billingWarning", episodeId: "1" }),
    ])
    const [after] = groupAccountBanners([
      item({ ...account, kind: "billingWarning", episodeId: "2" }),
    ])
    expect(before?.dismissKey).not.toBe(after?.dismissKey)
  })
})
