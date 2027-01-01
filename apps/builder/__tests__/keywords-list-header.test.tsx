// @vitest-environment node

import type { AutomatedResponseType } from "@chatbotx.io/database/partials"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

const { mockPathname } = vi.hoisted(() => ({
  mockPathname: { value: "/space/ws-1/automated-responses" },
}))

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "ws-1" }),
  usePathname: () => mockPathname.value,
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

const { KeywordsTab } = await import(
  "@/features/automated-response/keywords-tab"
)
const { KeywordsCard } = await import(
  "@/features/automated-response/keywords-card"
)
const { KeywordsDescription } = await import(
  "@/features/automated-response/keywords-description"
)

const LINK_TAG = /<a [^>]*>/g
const HREF = /href="([^"]+)"/

/** Each link's href, and whether it is marked as the current page. */
const linksFor = (activeType: AutomatedResponseType) => {
  mockPathname.value = `/space/ws-1/${activeType === "inbound" ? "" : "page-"}automated-responses`
  const markup = renderToStaticMarkup(
    createElement(KeywordsTab, { activeType }),
  )
  return Array.from(markup.matchAll(LINK_TAG), ([tag]) => ({
    href: tag.match(HREF)?.[1],
    current: tag.includes('aria-current="page"'),
  }))
}

describe("keyword list header", () => {
  test.each([
    ["inbound", true, false],
    ["outbound", false, true],
  ] as const)("links both lists and marks the %s one", (type, contact, page) => {
    expect(linksFor(type)).toEqual([
      { href: "/space/ws-1/automated-responses", current: contact },
      { href: "/space/ws-1/page-automated-responses", current: page },
    ])
  })

  test("marks the active list as current, not as the page, on a form page", () => {
    mockPathname.value = "/space/ws-1/page-automated-responses/create"
    const markup = renderToStaticMarkup(
      createElement(KeywordsTab, { activeType: "outbound" }),
    )

    expect(markup).not.toContain('aria-current="page"')
    expect(markup).toContain('aria-current="true"')
  })

  test("puts the switch above the content of its card", () => {
    const markup = renderToStaticMarkup(
      <KeywordsCard activeType="inbound">
        <form />
      </KeywordsCard>,
    )

    expect(markup).toContain('data-slot="card-content"')
    expect(markup.indexOf("<nav")).toBeGreaterThan(-1)
    expect(markup.indexOf("<nav")).toBeLessThan(markup.indexOf("<form"))
  })

  test("describes the Contact list, without the Page warning", () => {
    const markup = renderToStaticMarkup(
      createElement(KeywordsDescription, { type: "inbound" }),
    )

    expect(markup).toContain("keywords.descriptions.contact")
    expect(markup).not.toContain("keywords.pageWarning")
  })

  test("describes the Page list and warns about reply loops", () => {
    const markup = renderToStaticMarkup(
      createElement(KeywordsDescription, { type: "outbound" }),
    )

    expect(markup).toContain("keywords.descriptions.page")
    expect(markup).toContain("keywords.pageWarning")
  })
})
