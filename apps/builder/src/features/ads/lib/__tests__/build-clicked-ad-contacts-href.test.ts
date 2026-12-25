import { describe, expect, test } from "vitest"
import { contactFilterCriteriaSchema } from "@/features/contact-filter/schema"
import { buildClickedAdContactsHref } from "../build-clicked-ad-contacts-href"

const parseHref = (href: string | null) => {
  const url = new URL(href ?? "", "https://example.test")
  return {
    pathname: url.pathname,
    contactFilter: JSON.parse(url.searchParams.get("contactFilter") ?? "null"),
  }
}

describe("buildClickedAdContactsHref", () => {
  test("a Google ad with channel and inboxes: one exact clickedAd condition", () => {
    const { pathname, contactFilter } = parseHref(
      buildClickedAdContactsHref({
        workspaceId: "81399851597824",
        network: "google",
        adKey: "155~700123",
        from: "2026-12-01T00:00:00+07:00",
        to: "2026-12-08T00:00:00+07:00",
        channel: "zalo",
        inboxIds: ["11", "12"],
      }),
    )
    expect(pathname).toBe("/space/81399851597824/contacts")
    expect(contactFilter).toEqual({
      operator: "and",
      conditions: [
        {
          field: "clickedAd",
          operator: "in",
          adClick: {
            network: "google",
            adKey: "155~700123",
            from: "2026-12-01T00:00:00+07:00",
            to: "2026-12-08T00:00:00+07:00",
            channel: "zalo",
            inboxIds: ["11", "12"],
          },
        },
      ],
    })
    // The contacts page reads it with this schema; it must accept it.
    expect(contactFilterCriteriaSchema.safeParse(contactFilter).success).toBe(
      true,
    )
  })

  test("clickedAdKeys become adKeys next to the row's adKey", () => {
    const { contactFilter } = parseHref(
      buildClickedAdContactsHref({
        workspaceId: "1",
        network: "tiktok",
        adKey: "v2-1",
        clickedAdKeys: ["v2-1", "c1", "c2"],
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-02T00:00:00Z",
      }),
    )
    expect(contactFilter.conditions[0].adClick).toMatchObject({
      adKey: "v2-1",
      adKeys: ["v2-1", "c1", "c2"],
    })
    expect(contactFilterCriteriaSchema.safeParse(contactFilter).success).toBe(
      true,
    )
  })

  test("the Ad unknown row keeps adKey null and leaves out empty scopes", () => {
    const { contactFilter } = parseHref(
      buildClickedAdContactsHref({
        workspaceId: "1",
        network: "meta",
        adKey: null,
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-02T00:00:00Z",
        channel: null,
        inboxIds: [],
      }),
    )
    expect(contactFilter.conditions[0].adClick).toEqual({
      network: "meta",
      adKey: null,
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
    })
    expect(contactFilterCriteriaSchema.safeParse(contactFilter).success).toBe(
      true,
    )
  })

  test("no link for a selector the contacts page could not read", () => {
    const base = {
      workspaceId: "1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-02T00:00:00Z",
    }
    expect(
      buildClickedAdContactsHref({
        ...base,
        network: "google",
        adKey: "700123",
      }),
    ).toBeNull()
    expect(
      buildClickedAdContactsHref({
        ...base,
        network: "meta",
        adKey: "111",
        to: base.from,
      }),
    ).toBeNull()
  })
})
