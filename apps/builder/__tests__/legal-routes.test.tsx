// @vitest-environment node
import type { LegalDocument as LegalDocumentData } from "@chatbotx.io/business/tenant-legal-pages/documents"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByActiveHost: vi.fn(),
  requestUrl: { current: "" },
}))

// Only the service's inputs are replaced (repository, edition, licence), so the
// page, the head and the 404 boundary all run on what the real service decides.
vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  tenantRepository: {},
  tenantBusinessProfileRepository: {
    findByActiveHost: mocks.findByActiveHost,
  },
}))
vi.mock("../../../packages/business/src/keys", () => ({ isCloud: () => true }))
vi.mock("../../../packages/business/src/user/entitlements", () => ({
  hasLicenseFeature: async () => true,
}))
vi.mock("../../../packages/business/src/integration-context/keys", () => ({
  integrationContextEnv: () => ({
    NEXT_PUBLIC_BUILDER_URL: "https://app.platform.test",
    NEXT_PUBLIC_STORAGE_URL: undefined,
  }),
}))
vi.mock("@/lib/domain", () => ({
  getDomainFromHeader: async () => "app.banana.test",
  getOriginUrlFromHeader: async () => mocks.requestUrl.current,
}))
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND")
  },
}))
vi.mock("next-intl/server", () => ({
  getTranslations:
    async (namespace?: string) => (key: string, values?: { date: string }) =>
      [namespace, key].filter(Boolean).join(".") +
      (values ? `:${values.date}` : ""),
}))
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}))
vi.mock("@/app/not-found", () => ({ default: () => "ordinary-404" }))
vi.mock(
  "@/enterprise/features/legal-pages/components/legal-document-toolbar",
  () => ({ LegalDocumentToolbar: () => createElement("i", { id: "toolbar" }) }),
)
vi.mock("@/enterprise/features/legal-pages/legal-print.css", () => ({}))

const { default: LegalPage } = await import("../src/app/legal/[document]/page")
const { default: LegalNotFound } = await import(
  "../src/app/legal/[document]/not-found"
)
const { generateMetadata } = await import("../src/app/legal/layout")
const { LegalDocument } = await import(
  "../src/enterprise/features/legal-pages/components/legal-document"
)

const SECOND_HEADING = /<h3[^>]*>Second /
const THIRD_HEADING = /<h4[^>]*>Third<\/h4>/
const LEGAL_NAME = "Banana Agency Co., Ltd"
const FAVICON = "https://app.banana.test/storage/fav.png"
const LEGAL_URL = "https://app.banana.test/legal/terms"

const row = (overrides: Record<string, unknown> = {}) => ({
  contactEmail: "legal@banana.test",
  countryCode: "VN",
  domain: "app.banana.test",
  faviconPath: null,
  legalName: LEGAL_NAME,
  legalPagesLinkedAt: null,
  legalPagesPublishedAt: new Date("2026-12-01T00:00:00.000Z"),
  legalPagesUpdatedAt: new Date("2026-12-31T23:30:00.000Z"),
  logoDarkPath: null,
  logoLightPath: null,
  brandName: "Banana",
  registeredAddress: null,
  registrationNumber: null,
  status: "active",
  storageUrl: null,
  tenantId: "10",
  ...overrides,
})
const unpublished = () => row({ legalPagesPublishedAt: null })

const page = async (slug: string) =>
  renderToStaticMarkup(
    await LegalPage({ params: Promise.resolve({ document: slug }) }),
  )
const boundary = async () => renderToStaticMarkup(await LegalNotFound())

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requestUrl.current = LEGAL_URL
  mocks.findByActiveHost.mockResolvedValue(row())
})

describe("the legal page", () => {
  test("shows the logo, the tabs and the buttons inside the sheet, with an ISO date", async () => {
    mocks.findByActiveHost.mockResolvedValue(
      row({ logoLightPath: "logo.png", faviconPath: "fav.png" }),
    )

    const markup = await page("terms")

    const sheet = markup.slice(markup.indexOf("<main"))
    expect(markup.indexOf("logo.png")).toBeLessThan(markup.indexOf("<main"))
    expect(sheet.match(/<a [^>]*href="\/legal\/[a-z-]+"/g)).toHaveLength(4)
    expect(sheet).toContain('aria-current="page"')
    expect(sheet.indexOf('id="toolbar"')).toBeLessThan(
      sheet.indexOf("lastUpdated"),
    )
    expect(sheet).toContain("legalPages.public.lastUpdated:2026-12-31")
  })

  test.each([
    ["an unknown host", "terms", null],
    ["a slug outside the four", "security", row()],
    ["pages that are not published", "terms", unpublished()],
  ])("%s is an HTTP 404 through notFound()", async (_name, slug, served) => {
    mocks.findByActiveHost.mockResolvedValue(served)
    await expect(page(slug)).rejects.toThrow("NEXT_NOT_FOUND")
  })

  test("a tenant with no brand name shows its legal name in the header", async () => {
    mocks.findByActiveHost.mockResolvedValue(row({ brandName: null }))
    expect(await page("terms")).toContain(
      `<span class="font-semibold text-lg">${LEGAL_NAME.replace("&", "&amp;")}</span>`,
    )
  })
})

describe("the 404 boundary", () => {
  test("says not published only for unpublished pages of the requested document", async () => {
    mocks.findByActiveHost.mockResolvedValue(unpublished())
    expect(await boundary()).toContain("legalPages.public.notPublishedTitle")
  })

  test.each([
    ["an unknown host", LEGAL_URL, null],
    [
      "a slug outside the four",
      "https://app.banana.test/legal/security",
      unpublished(),
    ],
    ["no URL", "", unpublished()],
    ["an unparseable URL", "not a url", unpublished()],
    [
      "a path outside /legal",
      "https://app.banana.test/other/terms",
      unpublished(),
    ],
    [
      "a malformed escape",
      "https://app.banana.test/legal/%E0%A4%A",
      unpublished(),
    ],
  ])("%s shows the ordinary 404 page", async (_name, url, served) => {
    mocks.requestUrl.current = url
    mocks.findByActiveHost.mockResolvedValue(served)
    expect(await boundary()).toBe("ordinary-404")
  })
})

describe("the head of /legal", () => {
  test("an unknown host keeps the root layout's own metadata", async () => {
    mocks.findByActiveHost.mockResolvedValue(null)
    expect(await generateMetadata()).toEqual({})
  })

  test("a live page is titled with the document and the agency, with its favicon and no manifest", async () => {
    mocks.findByActiveHost.mockResolvedValue(row({ faviconPath: "fav.png" }))
    expect(await generateMetadata()).toEqual({
      description: "Terms of Service · Banana",
      icons: [{ rel: "icon", url: FAVICON }],
      manifest: null,
      title: "Terms of Service · Banana",
    })
  })

  test("a tenant with no brand name is titled with its legal name", async () => {
    mocks.findByActiveHost.mockResolvedValue(row({ brandName: null }))
    expect((await generateMetadata()).title).toBe(
      `Terms of Service · ${LEGAL_NAME}`,
    )
  })

  test("an unpublished page is titled neutrally", async () => {
    mocks.findByActiveHost.mockResolvedValue(unpublished())
    expect(await generateMetadata()).toMatchObject({
      description: "legalPages.public.notPublishedTitle",
      title: "legalPages.public.notPublishedTitle",
    })
  })

  test("a slug outside the four gets the plain 404 title", async () => {
    mocks.requestUrl.current = "https://app.banana.test/legal/security"
    expect(await generateMetadata()).toMatchObject({
      description: "notFound.description",
      title: "notFound.title",
    })
  })

  test.each([
    ["live", row()],
    ["notPublished", unpublished()],
  ])("with no favicon a %s page clears the icons and the manifest, never left to the root layout's", async (_kind, served) => {
    mocks.findByActiveHost.mockResolvedValue(served)
    expect(await generateMetadata()).toMatchObject({
      icons: null,
      manifest: null,
    })
  })
})

describe("LegalDocument", () => {
  const hostile = "<img src=x onerror=alert(1)>"
  const nested: LegalDocumentData = {
    intro: [{ type: "paragraph", text: `Opening ${hostile}` }],
    sections: [
      {
        blocks: [{ type: "paragraph", text: "Top." }],
        heading: "First",
        subsections: [
          {
            blocks: [{ type: "list", items: ["Inner"] }],
            heading: `Second ${hostile}`,
            subsections: [{ blocks: [], heading: "Third" }],
          },
        ],
      },
    ],
    title: "Title",
  }
  const html = renderToStaticMarkup(<LegalDocument document={nested} />)

  test("shows the intro under the title, each nested level as a deeper heading", () => {
    expect(html.indexOf("<h1")).toBeLessThan(html.indexOf("Opening"))
    expect(html.indexOf("Opening")).toBeLessThan(html.indexOf("First</h2>"))
    expect(html).toMatch(SECOND_HEADING)
    expect(html).toMatch(THIRD_HEADING)
  })

  test("renders company text as text, never as markup", () => {
    expect(html).not.toContain("<img")
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;")
  })
})
