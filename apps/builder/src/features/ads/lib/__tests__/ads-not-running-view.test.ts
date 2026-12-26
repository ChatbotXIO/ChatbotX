import { notRunningReasonCodes } from "@chatbotx.io/business/ads-not-running/schema"
import { describe, expect, test } from "vitest"
import en from "../../../../../messages/en.json"
import {
  isWorthExplaining,
  NOT_RUNNING_REASON_KEYS,
  NOT_RUNNING_SEVERITY_KEYS,
  notRunningSourceKeyOf,
} from "../ads-not-running-view"

const NOW = new Date("2026-12-20T12:00:00Z")
const lookup = (key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      en,
    )

const row = (over: Record<string, unknown> = {}) =>
  ({
    status: "active",
    presence: "listed",
    settings: null,
    account: { lifecycle: "active", status: "active" },
    ...over,
  }) as Parameters<typeof isWorthExplaining>[0]

describe("not running view", () => {
  test("every reason code has a title and advice in English", () => {
    for (const code of notRunningReasonCodes.options) {
      const keys = NOT_RUNNING_REASON_KEYS[code]
      expect(typeof lookup(keys.title), keys.title).toBe("string")
      expect(typeof lookup(keys.action), keys.action).toBe("string")
    }
    for (const key of Object.values(NOT_RUNNING_SEVERITY_KEYS)) {
      expect(typeof lookup(key), key).toBe("string")
    }
  })

  test("a Google ad set is an ad group; the account has its own label", () => {
    expect(notRunningSourceKeyOf("adSet", "google")).toBe(
      "ads.notRunning.source.adGroup",
    )
    expect(notRunningSourceKeyOf("adSet", "meta")).toBe(
      "ads.notRunning.source.adSet",
    )
    expect(typeof lookup(notRunningSourceKeyOf("account", "tiktok"))).toBe(
      "string",
    )
  })

  test("a delivering listed row with no schedule issue is not offered", () => {
    expect(isWorthExplaining(row(), NOW)).toBe(false)
  })

  test.each([
    ["not active", { status: "paused" }],
    ["unlisted", { presence: "unlisted" }],
    [
      "account access lost",
      { account: { lifecycle: "accessLost", status: "active" } },
    ],
    [
      "account disabled",
      { account: { lifecycle: "active", status: "disabled" } },
    ],
    [
      "not started",
      { settings: { startAt: "2026-12-25T00:00:00Z", endAt: null } },
    ],
    ["ended", { settings: { startAt: null, endAt: "2026-12-01T00:00:00Z" } }],
  ])("%s is offered", (_label, over) => {
    expect(isWorthExplaining(row(over), NOW)).toBe(true)
  })
})
