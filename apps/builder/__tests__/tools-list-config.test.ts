import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { canShowTool, TOOLS_CONFIG } from "@/features/tools/tools-list"

/**
 * The `permissions` jsonb column defaults to `{}` at runtime even though
 * `WorkspaceMemberPermissions` declares every flag required — `canShowTool`
 * (via `hasWorkspacePermission`) must fail closed on a partial object. Cast
 * through the real type (not `any`) so these tests exercise that runtime
 * shape without weakening type safety elsewhere.
 */
const permissions = (
  value: Partial<WorkspaceMemberPermissions>,
): WorkspaceMemberPermissions => value as WorkspaceMemberPermissions

describe("TOOLS_CONFIG — click-to-message-ads entry", () => {
  test("sits two after facebook-lead-ads", () => {
    const leadAdsIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "facebook-lead-ads",
    )
    const clickToMessageAdsIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "click-to-message-ads",
    )

    // `facebook-marketing-messages` now sits between them.
    expect(clickToMessageAdsIndex).toBe(leadAdsIndex + 2)
  })

  test("is gated by the ads permission", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "click-to-message-ads",
    )

    expect(entry && "permission" in entry ? entry.permission : undefined).toBe(
      "ads",
    )
  })

  test("has labelKey and descriptionKey under clickToMessageAds.*", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "click-to-message-ads",
    )

    expect(entry?.labelKey).toBe("clickToMessageAds.title")
    expect(entry?.descriptionKey).toBe("clickToMessageAds.description")
  })
})

describe("TOOLS_CONFIG — Ads section links", () => {
  test("the Lead Ads card opens the Leads page of the Ads section", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "facebook-lead-ads",
    )

    expect(entry?.getLink("ws_1")).toBe("/space/ws_1/ads/leads")
  })

  test("the Click to Message Ads card opens the Click to Message Ads page of the Ads section", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "click-to-message-ads",
    )

    expect(entry?.getLink("ws_1")).toBe("/space/ws_1/ads/click-to-message")
  })
})

describe("TOOLS_CONFIG — permission gating", () => {
  test("only click-to-message-ads, decision-profiles, and inbound-webhooks declare permissions", () => {
    const gatedEntries = TOOLS_CONFIG.filter(
      (config) => "permission" in config,
    ).map((config) => config.id)

    expect(gatedEntries).toEqual([
      "click-to-message-ads",
      "decision-profiles",
      "inbound-webhooks",
    ])
  })
})

describe("canShowTool", () => {
  test("is visible when the entry declares no permission", () => {
    expect(canShowTool(undefined, permissions({}))).toBe(true)
  })

  test("is visible for a superAdmin permission when permissions.superAdmin is true", () => {
    expect(canShowTool("superAdmin", permissions({ superAdmin: true }))).toBe(
      true,
    )
  })

  test("is hidden for a superAdmin permission when permissions.superAdmin is false", () => {
    expect(canShowTool("superAdmin", permissions({ superAdmin: false }))).toBe(
      false,
    )
  })

  test("is hidden (fail-closed) for a superAdmin permission when permissions is an empty partial object", () => {
    expect(canShowTool("superAdmin", permissions({}))).toBe(false)
  })

  test("an absent ads key is false, whatever analytics holds", () => {
    expect(canShowTool("ads", permissions({ analytics: true }))).toBe(false)
    expect(canShowTool("ads", permissions({ ads: true }))).toBe(true)
  })
})

describe("TOOLS_CONFIG — facebook-marketing-messages entry", () => {
  test("exists in the config", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "facebook-marketing-messages",
    )

    expect(entry).toBeDefined()
  })

  test("sits immediately after facebook-lead-ads", () => {
    const leadAdsIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "facebook-lead-ads",
    )
    const marketingMessagesIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "facebook-marketing-messages",
    )

    expect(marketingMessagesIndex).toBe(leadAdsIndex + 1)
  })

  test("links to the tool route", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "facebook-marketing-messages",
    )

    expect(entry && "getLink" in entry && entry.getLink?.("42")).toBe(
      "/space/42/fb-marketing-messages",
    )
  })
})

describe("TOOLS_CONFIG — mini-apps entry", () => {
  test("links to the Mini Apps list with miniApps.* labels", () => {
    const entry = TOOLS_CONFIG.find((config) => config.id === "mini-apps")
    expect(entry?.labelKey).toBe("miniApps.title")
    expect(entry?.descriptionKey).toBe("miniApps.description")
    expect(entry?.getLink?.("42")).toBe("/space/42/mini-apps")
  })
})

describe("TOOLS_CONFIG — inbound-webhooks entry", () => {
  test("links to the Inbound Webhooks list with inboundWebhooks.* labels", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "inbound-webhooks",
    )
    expect(entry?.labelKey).toBe("inboundWebhooks.title")
    expect(entry?.descriptionKey).toBe("inboundWebhooks.description")
    expect(entry?.getLink("42")).toBe("/space/42/inbound-webhooks")
  })

  test("sits after the decision-profiles card", () => {
    const decisionProfilesIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "decision-profiles",
    )
    const inboundWebhooksIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "inbound-webhooks",
    )

    expect(inboundWebhooksIndex).toBe(decisionProfilesIndex + 1)
  })

  test("is shown to super admins only", () => {
    const entry = TOOLS_CONFIG.find(
      (config) => config.id === "inbound-webhooks",
    )
    const permission =
      entry && "permission" in entry ? entry.permission : undefined
    expect(permission).toBe("superAdmin")
    expect(canShowTool(permission, permissions({ superAdmin: true }))).toBe(
      true,
    )
    expect(canShowTool(permission, permissions({ superAdmin: false }))).toBe(
      false,
    )
  })
})

describe("TOOLS_CONFIG — leaderboards entry", () => {
  test("links to the Leaderboards list with leaderboards.* labels", () => {
    const entry = TOOLS_CONFIG.find((config) => config.id === "leaderboards")
    expect(entry?.labelKey).toBe("leaderboards.title")
    expect(entry?.descriptionKey).toBe("leaderboards.description")
    expect(entry?.getLink?.("42")).toBe("/space/42/leaderboards")
  })

  test("sits right after minigames and is ungated like it", () => {
    const minigamesIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "minigames",
    )
    const leaderboardsIndex = TOOLS_CONFIG.findIndex(
      (config) => config.id === "leaderboards",
    )
    const entry = TOOLS_CONFIG[leaderboardsIndex]
    expect(leaderboardsIndex).toBe(minigamesIndex + 1)
    expect(entry && "permission" in entry).toBe(false)
  })
})

describe("TOOLS_CONFIG — places-near-me entry", () => {
  const entry = TOOLS_CONFIG.find((config) => config.id === "places-near-me")

  test("links to the places-near-me page", () => {
    expect(entry).toBeDefined()
    expect(
      (entry as { getLink?: (id: string) => string }).getLink?.("42"),
    ).toBe("/space/42/places-near-me")
  })
})
