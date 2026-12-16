import { describe, expect, test } from "vitest"
import { buildAdsExportHref } from "../build-ads-export-href"

describe("buildAdsExportHref", () => {
  const base = {
    workspaceId: "ws-1",
    range: { from: "2026-12-01", to: "2026-12-14" },
    timezone: "UTC",
  }
  const params = (href: string) => new URL(href, "http://x").searchParams

  test("without a channel it is the all-channels export", () => {
    const query = params(buildAdsExportHref(base))
    expect(query.get("channel")).toBe("all")
  })

  test("a channel without an inbox stays channel-wide", () => {
    const query = params(buildAdsExportHref({ ...base, channel: "messenger" }))
    expect(query.get("channel")).toBe("messenger")
    expect(query.has("integrationMessengerId")).toBe(false)
  })

  test.each([
    ["whatsapp", "integrationWhatsappId"],
    ["messenger", "integrationMessengerId"],
    ["instagram", "integrationInstagramId"],
  ] as const)("an inbox of %s uses %s only", (channel, field) => {
    const query = params(
      buildAdsExportHref({ ...base, channel, integrationId: "55" }),
    )
    expect(query.get(field)).toBe("55")
    expect(
      [...query.keys()].filter((key) => key.startsWith("integration")),
    ).toEqual([field])
  })
})
