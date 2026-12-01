import { describe, expect, test } from "vitest"
import { buildTemplatesHomeUrl } from "../src/features/templates/lib/templates-home-url"

describe("buildTemplatesHomeUrl", () => {
  test("drops the app subdomain of the platform domain", () => {
    expect(
      buildTemplatesHomeUrl("https://app.chatbotx.io/t/template?id=1&key=k"),
    ).toBe("https://chatbotx.io/templates")
  })

  test("follows a white-label domain, not the platform's", () => {
    expect(buildTemplatesHomeUrl("https://app.reseller.com/t/abc")).toBe(
      "https://reseller.com/templates",
    )
  })

  test("keeps a multi-part public suffix whole", () => {
    expect(buildTemplatesHomeUrl("https://bot.reseller.com.vn/store")).toBe(
      "https://reseller.com.vn/templates",
    )
    expect(buildTemplatesHomeUrl("https://a.b.reseller.co.uk/store")).toBe(
      "https://reseller.co.uk/templates",
    )
  })

  test("stays on a domain that has no subdomain", () => {
    expect(buildTemplatesHomeUrl("https://reseller.com.vn/t/abc")).toBe(
      "https://reseller.com.vn/templates",
    )
  })

  test("never collapses a hosted app onto a shared hosting suffix", () => {
    expect(buildTemplatesHomeUrl("https://myapp.vercel.app/t/abc")).toBe(
      "https://myapp.vercel.app/templates",
    )
  })

  test("keeps the current origin for localhost and IP hosts", () => {
    expect(buildTemplatesHomeUrl("http://localhost:3123/t/abc")).toBe(
      "http://localhost:3123/templates",
    )
    expect(buildTemplatesHomeUrl("http://127.0.0.1/t/abc")).toBe(
      "http://127.0.0.1/templates",
    )
  })

  test("returns null when there is no usable current URL", () => {
    expect(buildTemplatesHomeUrl("")).toBeNull()
    expect(buildTemplatesHomeUrl("not a url")).toBeNull()
  })
})
