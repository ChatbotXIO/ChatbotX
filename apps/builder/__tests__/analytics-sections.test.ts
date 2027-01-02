// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  ANALYTICS_SECTIONS,
  resolveActiveAnalyticsSection,
} from "@/features/analytics/lib/analytics-sections"

describe("ANALYTICS_SECTIONS", () => {
  test("lists every section in registry order, and none of them is an Ads or Google Ads section", () => {
    expect(ANALYTICS_SECTIONS.map((s) => s.id)).toEqual([
      "conversationIntelligence",
      "contacts",
      "conversations",
      "posts",
      "conversions",
    ])
  })

  test("every section has a unique id and segment", () => {
    expect(new Set(ANALYTICS_SECTIONS.map((s) => s.id)).size).toBe(
      ANALYTICS_SECTIONS.length,
    )
    expect(new Set(ANALYTICS_SECTIONS.map((s) => s.segment)).size).toBe(
      ANALYTICS_SECTIONS.length,
    )
  })
})

describe("resolveActiveAnalyticsSection", () => {
  test.each([
    [
      "/space/ws-1/dashboard/conversation-intelligence",
      "conversationIntelligence",
    ],
    ["/space/ws-1/dashboard/contacts", "contacts"],
    ["/space/ws-1/dashboard/posts", "posts"],
    ["/space/ws-1/dashboard/conversions", "conversions"],
  ])("%s is the %s section", (pathname, id) => {
    const active = resolveActiveAnalyticsSection(pathname)

    expect(active?.section.id).toBe(id)
    expect(active?.base).toBe("/space/ws-1/dashboard")
  })

  test("Conversions uses its destination filter instead of the shared inbox filter", () => {
    expect(
      resolveActiveAnalyticsSection("/space/ws-1/dashboard/conversions")
        ?.section.showsSharedFilters,
    ).toBe(false)
    expect(
      resolveActiveAnalyticsSection("/space/ws-1/dashboard/contacts")?.section
        .showsSharedFilters,
    ).toBe(true)
  })

  test.each([
    "/space/ws-1/dashboard",
    "/space/ws-1/dashboard/ads/messenger",
    "/space/ws-1/dashboard/ads/google",
    "/space/ws-1/dashboard/ads/conversion-events",
    "/space/ws-1/posts",
  ])("%s is not a section", (pathname) => {
    expect(resolveActiveAnalyticsSection(pathname)).toBeNull()
  })
})

test("Insights and Contacts preserve shared filters when switching sections", async () => {
  const { withSharedFilters, loadSharedFilters } = await import(
    "@/features/analytics/lib/shared-filter-params"
  )
  const filters = await loadSharedFilters({
    channels: "messenger,instagram",
    inboxIds: "7,8",
  })
  for (const name of ["conversation-intelligence", "contacts"]) {
    const path = `/space/ws-1/dashboard/${name}`
    expect(
      resolveActiveAnalyticsSection(path)?.section.showsSharedFilters,
    ).toBe(true)
    const next = new URL(
      withSharedFilters(path, filters),
      "https://test.example",
    )
    expect(await loadSharedFilters(next.searchParams)).toEqual({
      channels: ["messenger", "instagram"],
      inboxIds: ["7", "8"],
    })
  }
})
