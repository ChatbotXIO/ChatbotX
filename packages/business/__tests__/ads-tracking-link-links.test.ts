import type { InboxWithIntegrations } from "@chatbotx.io/database/types"
import { describe, expect, test, vi } from "vitest"

vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

const { buildInboxLink, canReceiveRef, canShareMinigame } = await import(
  "../src/inbox/utils"
)
const { ZALO_DEFAULT_GREETING } = await import(
  "../src/ads-tracking-link/zalo-link"
)
const { decodeRef, encodeRef } = await import("../src/referral/utils")
const { readWebClickIds } = await import("../src/contact-activity/web-source")
const { logger } = await import("../src/logger")

// Every link format below is built from the channel's official documentation
// (cited in `buildInboxLink`): docs only, not checked on a real payload.

const LINK_ID = "123456789012345678"
const TRACKING_REF = /^at_[0-9A-Za-z]+$/
const UNENCODED_PREFILL = /prefill_text=[^&]*[ #?]/
const TELEGRAM_START = /^[A-Za-z0-9_-]+$/
const REF = encodeRef({ type: "tracking-link", trackingLinkId: LINK_ID })

const inbox = (overrides: Record<string, unknown>) =>
  ({
    id: "inbox-1",
    name: "Renamed inbox",
    workspaceId: "workspace-1",
    sourceId: "page-1",
    channel: "messenger",
    ...overrides,
  }) as InboxWithIntegrations

const linkOf = (overrides: Record<string, unknown>) =>
  buildInboxLink("https://app.example", inbox(overrides), {
    type: "tracking-link",
    trackingLinkId: LINK_ID,
  })

describe("tracking-link ref", () => {
  test("is `at_` + base62 and decodes back to the link id", () => {
    expect(REF).toMatch(TRACKING_REF)
    expect(decodeRef(REF)).toEqual({
      type: "tracking-link",
      trackingLinkId: LINK_ID,
    })
  })

  test("fits Telegram's start parameter: at most 64 of A-Z a-z 0-9 _ -", () => {
    const longest = encodeRef({
      type: "tracking-link",
      trackingLinkId: "9223372036854775807",
    })
    expect(longest.length).toBeLessThanOrEqual(64)
    expect(longest).toMatch(TELEGRAM_START)
  })

  test("a bare, malformed, too long or out-of-range `at_` ref is no tracking link, and its text is never logged", () => {
    const malformed = [
      "at_",
      "at_!!",
      "at_2bX9 call me at 0901234567",
      "at_123456789012",
      // 62^11 - 1: eleven digits, above the largest bigint id.
      "at_zzzzzzzzzzz",
      "at_0",
    ]
    for (const ref of malformed) {
      expect(decodeRef(ref)).toBeUndefined()
    }
    const logged = JSON.stringify([
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.warn).mock.calls,
    ])
    expect(logged).not.toContain("0901234567")
    expect(logged).not.toContain("zzzzzzzzzzz")
  })

  test("a ref whose decoder throws is logged by reason only", () => {
    vi.mocked(logger.error).mockClear()
    expect(decodeRef("d_secret!text")).toBeUndefined()
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "secret",
    )
  })
})

describe("tracking-link URLs per channel", () => {
  test("Messenger: m.me/<page>?ref=", () => {
    expect(linkOf({})).toBe(`https://m.me/page-1?ref=${REF}`)
  })

  test("Instagram: ig.me/m/<username>?ref=", () => {
    expect(
      linkOf({
        channel: "instagram",
        integrationInstagram: { username: "acme.shop" },
      }),
    ).toBe(`https://ig.me/m/acme.shop?ref=${REF}`)
  })

  test("WhatsApp: wa.me/<number>?text=/ref-<ref>, visible to the customer", () => {
    const url = new URL(
      linkOf({
        channel: "whatsapp",
        integrationWhatsapp: { displayPhoneNumber: "84901234567" },
      }) ?? "",
    )
    expect(url.origin + url.pathname).toBe("https://wa.me/84901234567")
    expect(url.searchParams.get("text")).toBe(`/ref-${REF}`)
  })

  test("WhatsApp: the display number in digits only; no number, no link", () => {
    const url = new URL(
      linkOf({
        channel: "whatsapp",
        integrationWhatsapp: { displayPhoneNumber: "+84 90-123 4567" },
      }) ?? "",
    )
    expect(url.origin + url.pathname).toBe("https://wa.me/84901234567")
    for (const displayPhoneNumber of ["", "+"]) {
      expect(
        linkOf({
          channel: "whatsapp",
          integrationWhatsapp: { displayPhoneNumber },
        }),
      ).toBeUndefined()
    }
    expect(linkOf({ channel: "whatsapp" })).toBeUndefined()
  })

  test("Zalo: dynamic_param link carrying the ref, inside the documented length limits", () => {
    const url = new URL(linkOf({ channel: "zalo", sourceId: "oa-1" }) ?? "")
    expect(url.origin + url.pathname).toBe("https://zalo.me/oa-1")
    expect(url.searchParams.get("open_type")).toBe("c")
    expect(url.searchParams.get("dynamic_param")).toBe(REF)
    expect(url.searchParams.get("prefill_text")).toBe(ZALO_DEFAULT_GREETING)
    // Google's partner document gives 140 and 100 characters without saying
    // which field has which: the longest ref fits the smaller.
    const longest = encodeRef({
      type: "tracking-link",
      trackingLinkId: "9223372036854775807",
    })
    expect(longest.length).toBeLessThanOrEqual(100)
    // `?ref=` is dropped by Zalo, so any other ref keeps the plain OA link.
    expect(
      buildInboxLink("https://app.example", inbox({ channel: "zalo" }), {
        type: "flow",
        flowId: "1",
      }),
    ).not.toContain("dynamic_param")
  })

  test("Zalo: the seller's greeting is percent-encoded into prefill_text and reads back unchanged", () => {
    const greeting = "Chào shop & bạn #1? 100% ok"
    const link =
      buildInboxLink(
        "https://app.example",
        inbox({ channel: "zalo", sourceId: "oa-1" }),
        { type: "tracking-link", trackingLinkId: LINK_ID },
        greeting,
      ) ?? ""
    expect(link).not.toMatch(UNENCODED_PREFILL)
    const url = new URL(link)
    expect(url.searchParams.get("prefill_text")).toBe(greeting)
    expect(url.searchParams.get("dynamic_param")).toBe(REF)
  })

  test("Telegram: the bot username, never the inbox name a member can rename", () => {
    expect(
      linkOf({
        channel: "telegram",
        name: "Shop support",
        integrationTelegram: { name: "acme_bot" },
      }),
    ).toBe(`https://t.me/acme_bot?start=${REF}`)
    expect(linkOf({ channel: "telegram", name: "acme_bot" })).toBeUndefined()
  })

  test("LINE: oaMessage pre-fills /ref-<ref>; without a ref, the add-friend link", () => {
    expect(
      linkOf({ channel: "line", integrationLine: { basicId: "@acme" } }),
    ).toBe(`https://line.me/R/oaMessage/%40acme/?%2Fref-${REF}`)
    expect(
      buildInboxLink(
        "https://app.example",
        inbox({ channel: "line", integrationLine: { basicId: "@acme" } }),
      ),
    ).toBe("https://line.me/R/ti/p/@acme")
  })

  test("LINE reads only tracking refs: any other ref gets the add-friend link", () => {
    expect(canReceiveRef("line")).toBe(false)
    expect(canShareMinigame("line")).toBe(false)
    expect(
      buildInboxLink(
        "https://app.example",
        inbox({ channel: "line", integrationLine: { basicId: "@acme" } }),
        { type: "reflink", name: "summer" },
      ),
    ).toBe("https://line.me/R/ti/p/@acme")
  })
})

describe("readWebClickIds (docs only, not checked on a real payload)", () => {
  test("reads one click id per network from the landing page address", () => {
    expect(
      readWebClickIds(
        "https://shop.example/p?utm_source=fb&fbclid=IwAR0abc&gclid=Cj0K&ttclid=E.C.P",
      ),
    ).toEqual([
      { provider: "google", clickIdType: "gclid", clickId: "Cj0K" },
      { provider: "meta", clickIdType: "fbclid", clickId: "IwAR0abc" },
      { provider: "tiktok", clickIdType: "ttclid", clickId: "E.C.P" },
    ])
  })

  test("Google: gclid first, then wbraid, then gbraid", () => {
    expect(
      readWebClickIds("https://shop.example/?gbraid=g2&wbraid=w1"),
    ).toEqual([{ provider: "google", clickIdType: "wbraid", clickId: "w1" }])
  })

  test("a value too long is dropped and reported; a non-web URL reads nothing", () => {
    const onDropped = vi.fn()
    expect(
      readWebClickIds(
        `https://shop.example/?fbclid=${"a".repeat(201)}`,
        onDropped,
      ),
    ).toEqual([])
    expect(onDropped).toHaveBeenCalledWith({ name: "fbclid", bytes: 201 })
    expect(readWebClickIds("ftp://shop.example/?gclid=x")).toEqual([])
    expect(readWebClickIds(null)).toEqual([])
  })
})
