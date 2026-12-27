import { describe, expect, test } from "vitest"
import {
  type ExplainAccount,
  type ExplainInput,
  type ExplainNode,
  explainNotRunning,
} from "../src/ads-not-running/reasons"

const NOW = new Date("2026-12-20T12:00:00Z")

const node = (over: Partial<ExplainNode> = {}): ExplainNode => ({
  level: "campaign",
  name: "Summer",
  status: "active",
  configuredStatus: "ACTIVE",
  effectiveStatus: "ACTIVE",
  providerStatus: null,
  statusReasons: [],
  reviewStatus: null,
  tombstonedAt: null,
  settings: null,
  ...over,
})
const settings = (
  over: Partial<NonNullable<ExplainNode["settings"]>>,
): NonNullable<ExplainNode["settings"]> => ({
  dailyBudget: null,
  lifetimeBudget: null,
  spendCap: null,
  budgetCurrency: null,
  startAt: null,
  endAt: null,
  bidStrategy: null,
  bidAmount: null,
  budgetKey: null,
  isBudgetShared: null,
  budgetReferenceCount: null,
  ...over,
})
const account = (over: Partial<ExplainAccount> = {}): ExplainAccount => ({
  name: "Shop",
  lifecycle: "active",
  status: "active",
  providerStatus: null,
  ...over,
})
const explain = (over: Partial<ExplainInput> & Pick<ExplainInput, "node">) =>
  explainNotRunning({
    network: "meta",
    now: NOW,
    ancestors: [],
    account: account(),
    syncHealth: "ok",
    ...over,
  })
const codes = (result: ReturnType<typeof explain>) =>
  result.reasons.map((reason) => reason.code)

describe("explainNotRunning: one reason each", () => {
  test("an active object with a healthy copy has no reason", () => {
    const result = explain({ node: node() })
    expect(result).toEqual({ verdict: "noReasonFound", reasons: [] })
  })

  test("a deleted object says only that", () => {
    const result = explain({
      node: node({ status: "deleted", configuredStatus: "PAUSED" }),
      account: account({ status: "disabled" }),
    })
    expect(codes(result)).toEqual(["deleted"])
    expect(result.reasons[0]?.source).toEqual({
      level: "campaign",
      name: "Summer",
    })
  })

  test("an archived object", () => {
    expect(codes(explain({ node: node({ status: "archived" }) }))).toEqual([
      "archived",
    ])
  })

  test.each([
    ["meta", "PAUSED"],
    ["google", "PAUSED"],
    ["tiktok", "DISABLE"],
  ] as const)("%s: its own switch off", (network, configuredStatus) => {
    const result = explain({
      network,
      node: node({ status: "paused", configuredStatus }),
    })
    expect(codes(result)).toEqual(["switchedOff"])
    expect(result.verdict).toBe("notDelivering")
  })

  test("a tombstoned object is no longer listed (a warning, not a verdict)", () => {
    const result = explain({
      node: node({ tombstonedAt: new Date("2026-12-19T00:00:00Z") }),
    })
    expect(codes(result)).toEqual(["unlisted"])
    expect(result.verdict).toBe("noReasonFound")
  })

  test("rejected and in review", () => {
    expect(codes(explain({ node: node({ status: "rejected" }) }))).toEqual([
      "rejected",
    ])
    expect(codes(explain({ node: node({ status: "inReview" }) }))).toEqual([
      "inReview",
    ])
  })

  test("Meta billing information missing is named, not a generic issue", () => {
    const result = explain({
      node: node({
        status: "withIssues",
        effectiveStatus: "PENDING_BILLING_INFO",
      }),
    })
    expect(codes(result)).toEqual(["billingInfoMissing"])
  })

  test("a word we have no meaning for is a generic issue", () => {
    const result = explain({
      network: "tiktok",
      node: node({
        status: "withIssues",
        effectiveStatus: "ADGROUP_STATUS_PIXEL_UNBIND",
      }),
    })
    expect(codes(result)).toEqual(["hasIssues"])
    expect(result.verdict).toBe("noReasonFound")
  })

  test("a word that says it does not deliver blocks", () => {
    expect(
      explain({
        network: "google",
        node: node({ status: "withIssues", providerStatus: "NOT_ELIGIBLE" }),
      }).verdict,
    ).toBe("notDelivering")
    expect(
      explain({
        network: "tiktok",
        node: node({
          status: "withIssues",
          effectiveStatus: "AD_STATUS_PARTIAL_AUDIT_NO_DELIVERY",
        }),
      }).verdict,
    ).toBe("notDelivering")
  })

  test("Google: not eligible still blocks when the ad is also only partly approved", () => {
    const result = explain({
      network: "google",
      node: node({
        status: "withIssues",
        providerStatus: "NOT_ELIGIBLE",
        reviewStatus: "APPROVED_LIMITED",
      }),
    })
    expect(
      result.reasons.map((reason) => [reason.code, reason.severity]),
    ).toEqual([
      ["hasIssues", "blocking"],
      ["partlyApproved", "warning"],
    ])
    expect(result.verdict).toBe("notDelivering")
  })

  test("Google: not eligible blocks even when the status was normalised to in review", () => {
    const result = explain({
      network: "google",
      node: node({ status: "inReview", providerStatus: "NOT_ELIGIBLE" }),
    })
    expect(result.verdict).toBe("notDelivering")
    expect(result.reasons.map((reason) => reason.code)).toEqual([
      "inReview",
      "hasIssues",
    ])
  })

  test("TikTok: the first review holds delivery, a review of a change does not", () => {
    expect(
      explain({
        network: "tiktok",
        node: node({
          status: "inReview",
          effectiveStatus: "ADGROUP_STATUS_AUDIT",
        }),
      }).verdict,
    ).toBe("notDelivering")
    const reaudit = explain({
      network: "tiktok",
      node: node({
        status: "inReview",
        effectiveStatus: "ADGROUP_STATUS_REAUDIT",
      }),
    })
    expect(reaudit.verdict).toBe("noReasonFound")
    expect(reaudit.reasons[0]).toMatchObject({
      code: "inReview",
      severity: "warning",
    })
  })

  test("a Google review in progress is a warning: the process word is not stored", () => {
    const result = explain({
      network: "google",
      node: node({ status: "inReview" }),
    })
    expect(result.reasons[0]).toMatchObject({
      code: "inReview",
      severity: "warning",
    })
  })

  test("a status we do not read says that nothing more is stored", () => {
    const result = explain({ node: node({ status: "other" }) })
    expect(codes(result)).toEqual(["noStoredDetail"])
  })

  test.each([
    ["disabled", "accountDisabled"],
    ["closed", "accountClosed"],
    ["withIssues", "hasIssues"],
    ["inReview", "inReview"],
    ["rejected", "rejected"],
  ] as const)("account %s", (status, code) => {
    const result = explain({ node: node(), account: account({ status }) })
    expect(codes(result)).toEqual([code])
    expect(result.reasons[0]?.source).toEqual({
      level: "account",
      name: "Shop",
    })
  })

  test("an account we lost access to says the copy is the last seen one", () => {
    const result = explain({
      node: node(),
      account: account({ lifecycle: "accessLost" }),
      syncHealth: "failing",
    })
    expect(codes(result)).toEqual(["accessLost"])
    expect(result.verdict).toBe("noReasonFound")
  })

  test.each([
    "delayed",
    "failing",
    "incomplete",
    "notSynced",
    "waiting",
  ] as const)("sync %s: the copy may be behind", (syncHealth) => {
    const result = explain({ node: node(), syncHealth })
    expect(result.reasons).toEqual([
      {
        code: "syncStale",
        severity: "warning",
        source: null,
        date: null,
        syncHealth,
      },
    ])
  })

  test("a syncing or healthy copy is not stale", () => {
    expect(codes(explain({ node: node(), syncHealth: "syncing" }))).toEqual([])
    expect(codes(explain({ node: node(), syncHealth: null }))).toEqual([])
  })
})

describe("explainNotRunning: schedule", () => {
  test("not started, with the stored date", () => {
    const result = explain({
      node: node({
        level: "adSet",
        settings: settings({ startAt: new Date("2026-12-25T00:00:00Z") }),
      }),
    })
    expect(result.reasons[0]).toMatchObject({
      code: "notStarted",
      date: "2026-12-25T00:00:00.000Z",
    })
  })

  test("ended, with the stored date; an end exactly now has ended", () => {
    const result = explain({
      node: node({ settings: settings({ endAt: NOW }) }),
    })
    expect(result.reasons[0]).toMatchObject({
      code: "ended",
      date: NOW.toISOString(),
    })
  })

  test("a running window has no schedule reason", () => {
    const result = explain({
      node: node({
        settings: settings({
          startAt: new Date("2026-12-01T00:00:00Z"),
          endAt: new Date("2026-12-31T00:00:00Z"),
        }),
      }),
    })
    expect(codes(result)).toEqual([])
  })

  test("a campaign that has not started blocks its ad", () => {
    const result = explain({
      node: node({ level: "ad" }),
      ancestors: [
        node({
          settings: settings({ startAt: new Date("2026-12-25T00:00:00Z") }),
        }),
      ],
    })
    expect(result.reasons[0]).toMatchObject({
      code: "notStarted",
      source: { level: "campaign", name: "Summer" },
    })
  })

  test("Google's campaign words stand in when a date is not stored", () => {
    expect(
      codes(
        explain({
          network: "google",
          node: node({
            statusReasons: ["CAMPAIGN_PENDING"],
            providerStatus: "PENDING",
            status: "other",
          }),
        }),
      ),
    ).toEqual(["notStarted"])
    expect(
      codes(
        explain({
          network: "google",
          node: node({ providerStatus: "ENDED", status: "other" }),
        }),
      ),
    ).toEqual(["ended"])
  })

  test("Google: an ad group or ad that is PENDING (ads in review) is not a schedule", () => {
    for (const level of ["adSet", "ad"] as const) {
      const result = explain({
        network: "google",
        node: node({ level, providerStatus: "PENDING", status: "other" }),
      })
      expect(codes(result)).toEqual(["noStoredDetail"])
    }
  })
})

describe("explainNotRunning: parents", () => {
  const campaignOff = node({
    name: "Parent campaign",
    status: "paused",
    configuredStatus: "PAUSED",
  })
  const adSetOff = node({
    level: "adSet",
    name: "Parent set",
    status: "paused",
    configuredStatus: "PAUSED",
  })

  test("Meta ad paused by its ad set: the ad set is named, not the ad", () => {
    const result = explain({
      node: node({
        level: "ad",
        name: "Ad",
        status: "paused",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ADSET_PAUSED",
      }),
      ancestors: [node({ name: "C", configuredStatus: "ACTIVE" }), adSetOff],
    })
    expect(result.reasons).toHaveLength(1)
    expect(result.reasons[0]).toMatchObject({
      code: "switchedOff",
      source: { level: "adSet", name: "Parent set" },
    })
  })

  test("own switch first, then the nearest parent, then the campaign", () => {
    const result = explain({
      node: node({
        level: "ad",
        name: "Ad",
        status: "paused",
        configuredStatus: "PAUSED",
      }),
      ancestors: [campaignOff, adSetOff],
    })
    expect(result.reasons.map((reason) => reason.source?.name)).toEqual([
      "Ad",
      "Parent set",
      "Parent campaign",
    ])
  })

  test("paused above by an explicit word, with the parent not in our copy", () => {
    const result = explain({
      node: node({
        level: "ad",
        status: "paused",
        configuredStatus: "ENABLE",
        effectiveStatus: "AD_STATUS_ADGROUP_DISABLE",
      }),
      network: "tiktok",
    })
    expect(codes(result)).toEqual(["pausedAbove"])
  })

  test("paused with no switch and no word is not blamed on a parent", () => {
    const result = explain({
      node: node({ status: "paused", configuredStatus: null }),
    })
    expect(codes(result)).toEqual(["noStoredDetail"])
  })

  test("an archived parent does not hide the object's own deletion", () => {
    const result = explain({
      node: node({ level: "ad", name: "Ad", status: "deleted" }),
      ancestors: [node({ name: "Camp", status: "archived" })],
    })
    expect(
      result.reasons.map((reason) => [reason.code, reason.source?.level]),
    ).toEqual([
      ["deleted", "ad"],
      ["archived", "campaign"],
    ])
  })

  test("a removal an ancestor shows belongs to the ancestor", () => {
    const result = explain({
      network: "google",
      node: node({ level: "ad", name: "Ad", status: "deleted" }),
      ancestors: [node({ name: "Camp", status: "deleted" })],
    })
    expect(result.reasons).toHaveLength(1)
    expect(result.reasons[0]?.source).toEqual({
      level: "campaign",
      name: "Camp",
    })
  })

  test("a parent that is rejected is named", () => {
    const result = explain({
      node: node({ level: "ad" }),
      ancestors: [node({ status: "rejected", name: "Parent campaign" })],
    })
    expect(result.reasons[0]).toMatchObject({
      code: "rejected",
      source: { level: "campaign", name: "Parent campaign" },
    })
  })
})

describe("explainNotRunning: budget", () => {
  test.each([
    "ADGROUP_STATUS_BUDGET_EXCEED",
    "AD_STATUS_BUDGET_EXCEED",
    "CAMPAIGN_STATUS_BUDGET_EXCEED",
  ])("TikTok %s: the budget is used up", (effectiveStatus) => {
    const result = explain({
      network: "tiktok",
      node: node({ status: "withIssues", effectiveStatus }),
    })
    expect(codes(result)).toEqual(["budgetUsedUp"])
  })

  test("TikTok: an ad's budget word is its ad group's budget", () => {
    const result = explain({
      network: "tiktok",
      node: node({
        level: "ad",
        status: "withIssues",
        effectiveStatus: "AD_STATUS_BUDGET_EXCEED",
      }),
    })
    expect(result.reasons[0]).toMatchObject({
      code: "budgetUsedUp",
      source: { level: "adSet" },
    })
  })

  test("TikTok: the campaign's budget used up is about the campaign", () => {
    const result = explain({
      network: "tiktok",
      node: node({
        level: "adSet",
        status: "withIssues",
        effectiveStatus: "ADGROUP_STATUS_CAMPAIGN_EXCEED",
      }),
    })
    expect(result.reasons[0]).toMatchObject({
      code: "budgetUsedUp",
      source: { level: "campaign" },
    })
  })

  test("TikTok: balance too low is about the account", () => {
    const result = explain({
      network: "tiktok",
      node: node({
        status: "withIssues",
        effectiveStatus: "ADGROUP_STATUS_BALANCE_EXCEED",
      }),
    })
    expect(result.reasons).toHaveLength(1)
    expect(result.reasons[0]).toMatchObject({
      code: "balanceTooLow",
      source: { level: "account" },
    })
  })

  test("Meta and Google never claim a used-up budget", () => {
    for (const network of ["meta", "google"] as const) {
      const result = explain({
        network,
        node: node({
          status: "withIssues",
          effectiveStatus: "WITH_ISSUES",
          statusReasons: ["BUDGET_CONSTRAINED"],
        }),
      })
      expect(codes(result)).not.toContain("budgetUsedUp")
    }
  })

  test("Google: a budget that limits delivery is a note, not a block", () => {
    const result = explain({
      network: "google",
      node: node({
        providerStatus: "LIMITED",
        status: "withIssues",
        statusReasons: ["BUDGET_CONSTRAINED"],
      }),
    })
    expect(
      result.reasons.map((reason) => [reason.code, reason.severity]),
    ).toEqual([
      ["hasIssues", "warning"],
      ["budgetLimited", "info"],
    ])
    expect(result.verdict).toBe("noReasonFound")
  })
})

describe("explainNotRunning: learning phase", () => {
  test("Google: learning is a note on a delivering object", () => {
    const result = explain({
      network: "google",
      node: node({ providerStatus: "LEARNING" }),
    })
    expect(result.reasons).toEqual([
      {
        code: "learning",
        severity: "info",
        source: { level: "campaign", name: "Summer" },
        date: null,
        syncHealth: null,
      },
    ])
  })

  test("Meta and TikTok have no learning label", () => {
    for (const network of ["meta", "tiktok"] as const) {
      const result = explain({
        network,
        node: node({
          providerStatus: "LEARNING",
          statusReasons: ["BIDDING_STRATEGY_LEARNING"],
        }),
      })
      expect(codes(result)).toEqual([])
    }
  })
})

describe("explainNotRunning: ordering per network", () => {
  test("Meta: gone > switches > review > account > schedule > copy", () => {
    const result = explain({
      network: "meta",
      node: node({
        level: "adSet",
        status: "rejected",
        configuredStatus: "PAUSED",
        settings: settings({ startAt: new Date("2026-12-25T00:00:00Z") }),
        tombstonedAt: new Date("2026-12-19T00:00:00Z"),
      }),
      account: account({ status: "disabled" }),
      syncHealth: "delayed",
    })
    expect(codes(result)).toEqual([
      "unlisted",
      "switchedOff",
      "rejected",
      "accountDisabled",
      "notStarted",
      "syncStale",
    ])
  })

  test("Google: own switch, partly approved, schedule, learning note, copy", () => {
    const result = explain({
      network: "google",
      node: node({
        level: "ad",
        status: "withIssues",
        configuredStatus: "PAUSED",
        reviewStatus: "APPROVED_LIMITED",
        providerStatus: "LEARNING",
        settings: null,
      }),
      ancestors: [
        node({
          settings: settings({ endAt: new Date("2026-12-01T00:00:00Z") }),
        }),
      ],
      syncHealth: "failing",
    })
    expect(codes(result)).toEqual([
      "switchedOff",
      "partlyApproved",
      "ended",
      "learning",
      "syncStale",
    ])
  })

  test("TikTok: switch, review, account, budget, copy", () => {
    const result = explain({
      network: "tiktok",
      node: node({
        level: "adSet",
        status: "withIssues",
        configuredStatus: "DISABLE",
        effectiveStatus: "ADGROUP_STATUS_BUDGET_EXCEED",
      }),
      account: account({ status: "withIssues" }),
      syncHealth: "notSynced",
    })
    expect(codes(result)).toEqual([
      "switchedOff",
      "hasIssues",
      "budgetUsedUp",
      "syncStale",
    ])
  })
})
