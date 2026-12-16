import { describe, expect, test } from "vitest"
import { buildWhatsappRetargetHref } from "../build-whatsapp-retarget-href"

describe("buildWhatsappRetargetHref", () => {
  test("builds a deep-link with channel, integration, and a single ctwaRetarget condition", () => {
    const href = buildWhatsappRetargetHref({
      workspaceId: "81399851597824",
      adId: "238512000000102",
      range: { from: "2026-07-13", to: "2026-08-12" },
      integrationWhatsappId: "999",
    })

    const url = new URL(href, "https://example.test")
    expect(url.pathname).toBe("/space/81399851597824/broadcasts/create")
    expect(url.searchParams.get("channel")).toBe("whatsapp")
    expect(url.searchParams.get("integrationWhatsappId")).toBe("999")

    const contactFilter = JSON.parse(
      url.searchParams.get("contactFilter") ?? "null",
    )
    expect(contactFilter).toEqual({
      operator: "and",
      conditions: [
        {
          field: "ctwaRetarget",
          segment: "conversations",
          adId: "238512000000102",
          channel: "whatsapp",
          // Carried inside the condition (scopes the segment to this
          // integration for parity with the Facebook path), not only in the URL.
          integrationWhatsappId: "999",
          since: "2026-07-13",
          until: "2026-08-12",
        },
      ],
    })
  })

  test("omits adId when unattributed and integrationWhatsappId when not selected, but always encodes channel:whatsapp", () => {
    const href = buildWhatsappRetargetHref({
      workspaceId: "81399851597824",
      adId: null,
      range: { from: "2026-07-13", to: "2026-08-12" },
      integrationWhatsappId: null,
    })

    const url = new URL(href, "https://example.test")
    expect(url.searchParams.has("integrationWhatsappId")).toBe(false)

    const contactFilter = JSON.parse(
      url.searchParams.get("contactFilter") ?? "null",
    )
    // Regression guard: `buildCtwaSegmentPredicate` treats BOTH `channel`
    // and `integrationWhatsappId` omitted as "any channel" — without an
    // explicit `channel: "whatsapp"` here, a WhatsApp-labeled broadcast with
    // no account selected would silently match messenger/instagram
    // conversations too.
    expect(contactFilter.conditions[0]).toEqual({
      field: "ctwaRetarget",
      segment: "conversations",
      channel: "whatsapp",
      since: "2026-07-13",
      until: "2026-08-12",
    })
    expect(contactFilter.conditions[0]).not.toHaveProperty("adId")
  })
})
