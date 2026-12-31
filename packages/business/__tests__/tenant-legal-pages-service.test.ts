import { getCountries } from "libphonenumber-js"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { legalDocuments } from "../src/enterprise/tenant-legal-pages/documents"
import {
  legalPagesDetailsSchema,
  previewLegalPagesSchema,
  updateLegalPagesSchema,
} from "../src/enterprise/tenant-legal-pages/schema"

const ROOT = "1"
const TENANT = "10"
const PLATFORM_HOST = "app.platform.test"

const mocks = vi.hoisted(() => ({
  isCloud: vi.fn(),
  hasLicenseFeature: vi.fn(),
  resolveTenantAdminScope: vi.fn(),
  lockById: vi.fn(),
  findForTenant: vi.fn(),
  findByActiveHost: vi.fn(),
  upsert: vi.fn(),
}))
const tx = { marker: "tx" }

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (run: (client: unknown) => unknown) => run(tx) },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  tenantRepository: { lockById: mocks.lockById },
  tenantBusinessProfileRepository: {
    findForTenant: mocks.findForTenant,
    findByActiveHost: mocks.findByActiveHost,
    upsert: mocks.upsert,
  },
}))
vi.mock("../src/keys", () => ({ isCloud: mocks.isCloud }))
vi.mock("../src/user/entitlements", () => ({
  hasLicenseFeature: mocks.hasLicenseFeature,
}))
vi.mock("../src/enterprise/tenant", () => ({
  resolveTenantAdminScope: mocks.resolveTenantAdminScope,
}))
vi.mock("../src/integration-context/keys", () => ({
  integrationContextEnv: () => ({
    NEXT_PUBLIC_BUILDER_URL: `https://${PLATFORM_HOST}`,
    NEXT_PUBLIC_STORAGE_URL: undefined,
  }),
}))

const { LegalPagesIncompleteException, tenantLegalPagesService } = await import(
  "../src/enterprise/tenant-legal-pages/service"
)

const PLATFORM_BRAND_NAMES = /chatbotx|ahachat/i
const PUBLISHED_AT = new Date("2026-12-01T00:00:00.000Z")
const LINKED_AT = new Date("2026-12-02T00:00:00.000Z")

const baseRow = (overrides: Record<string, unknown> = {}) => ({
  tenantId: TENANT,
  status: "active",
  brandName: "Banana",
  logoLightPath: null,
  logoDarkPath: null,
  faviconPath: null,
  storageUrl: null,
  policyUrl: null,
  termsOfServiceUrl: null,
  domain: "app.banana.test",
  legalName: "Banana Agency Co., Ltd",
  registeredAddress: null,
  countryCode: "VN",
  registrationNumber: null,
  contactEmail: "legal@banana.test",
  legalPagesPublishedAt: null,
  legalPagesLinkedAt: null,
  legalPagesUpdatedAt: null,
  ...overrides,
})
const publishedRow = (overrides: Record<string, unknown> = {}) =>
  baseRow({ legalPagesPublishedAt: PUBLISHED_AT, ...overrides })

const owner = { kind: "owner", ownerId: "owner-1" } as const

const code = async (run: Promise<unknown>) =>
  await run.then(
    () => null,
    (error: { code?: string }) => error.code ?? "other",
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isCloud.mockReturnValue(true)
  mocks.hasLicenseFeature.mockResolvedValue(true)
  mocks.resolveTenantAdminScope.mockResolvedValue(TENANT)
  mocks.lockById.mockResolvedValue(true)
  mocks.findForTenant.mockResolvedValue(baseRow())
  mocks.findByActiveHost.mockResolvedValue(null)
  mocks.upsert.mockImplementation(async (_id: string, values: object) => values)
})

const update = (input: object, scope: object = owner) =>
  tenantLegalPagesService.update({
    scope: scope as typeof owner,
    input: input as never,
  })

describe("eligibility, shared by get, update, preview, serve and links", () => {
  test.each([
    ["self-host", () => mocks.isCloud.mockReturnValue(false)],
    [
      "no customBranding licence",
      () => mocks.hasLicenseFeature.mockResolvedValue(false),
    ],
    [
      "a suspended tenant",
      () =>
        mocks.findForTenant.mockResolvedValue(baseRow({ status: "suspended" })),
    ],
    [
      "the root tenant",
      () => mocks.resolveTenantAdminScope.mockResolvedValue(ROOT),
    ],
    [
      "an owner with no tenant",
      () => mocks.resolveTenantAdminScope.mockResolvedValue(null),
    ],
  ])("%s is refused on every admin operation with 403", async (_name, arrange) => {
    arrange()
    const operations = [
      tenantLegalPagesService.get({ scope: owner }),
      update({ legalName: "X" }),
      tenantLegalPagesService.preview({
        scope: owner,
        input: { document: "terms" },
      }),
    ]
    for (const operation of operations) {
      expect(await code(operation)).toBe("legalPagesNotAvailable")
    }
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a root scope never reaches the database", async () => {
    mocks.resolveTenantAdminScope.mockResolvedValue(ROOT)
    await code(update({ legalName: "X" }, { kind: "root" }))
    expect(mocks.lockById).not.toHaveBeenCalled()
    expect(mocks.findForTenant).not.toHaveBeenCalled()
  })

  test("a tenant that vanished before the lock is refused", async () => {
    mocks.lockById.mockResolvedValue(false)
    expect(await code(update({ legalName: "X" }))).toBe(
      "legalPagesNotAvailable",
    )
  })

  test("serving needs cloud and the licence", async () => {
    mocks.findByActiveHost.mockResolvedValue(publishedRow())
    mocks.isCloud.mockReturnValue(false)
    expect(
      await tenantLegalPagesService.serveByHost({
        host: "app.banana.test",
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
    expect(mocks.findByActiveHost).not.toHaveBeenCalled()
  })
})

describe("tenancy", () => {
  test("the tenant is the one the owner resolves to, never a value from the input", async () => {
    await update({ legalName: "New name", tenantId: "999" })
    expect(mocks.resolveTenantAdminScope).toHaveBeenCalledWith(owner)
    expect(mocks.lockById).toHaveBeenCalledWith(TENANT, tx)
    expect(mocks.findForTenant).toHaveBeenCalledWith(TENANT, tx)
    expect(mocks.upsert).toHaveBeenCalledWith(TENANT, expect.anything(), tx)
  })

  test("the page of agency A is built only from the row of the host's own tenant", async () => {
    mocks.findByActiveHost.mockImplementation(async (host: string) =>
      host === "a.example.test"
        ? publishedRow({ legalName: "Agency A", domain: host })
        : publishedRow({ legalName: "Agency B", domain: host }),
    )
    const served = await tenantLegalPagesService.serveByHost({
      host: "A.Example.Test ",
      slug: "terms",
    })
    expect(mocks.findByActiveHost).toHaveBeenCalledWith("a.example.test")
    expect(JSON.stringify(served)).toContain("Agency A")
    expect(JSON.stringify(served)).not.toContain("Agency B")
  })

  test.each([
    ["the platform host", PLATFORM_HOST],
    ["a blank host", ""],
    ["no host", null],
  ])("%s never serves and runs no query", async (_name, host) => {
    expect(
      await tenantLegalPagesService.serveByHost({ host, slug: "terms" }),
    ).toEqual({ kind: "notFound" })
    expect(mocks.findByActiveHost).not.toHaveBeenCalled()
  })

  test("an unknown host is a 404", async () => {
    expect(
      await tenantLegalPagesService.serveByHost({
        host: "nobody.test",
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
  })

  test.each([
    ["published", publishedRow()],
    ["unpublished", baseRow()],
  ])("a slug outside the four on an agency domain with %s pages is an unknown document in the agency's look", async (_state, row) => {
    mocks.findByActiveHost.mockResolvedValue(row)
    for (const slug of ["security", "TERMS", "", "../terms"]) {
      expect(
        await tenantLegalPagesService.serveByHost({
          host: "app.banana.test",
          slug,
        }),
      ).toEqual({
        kind: "unknownDocument",
        brand: { name: "Banana", logoUrl: null, faviconUrl: null },
      })
    }
  })

  test("a row of the root tenant on a host never serves", async () => {
    mocks.findByActiveHost.mockResolvedValue(publishedRow({ tenantId: ROOT }))
    expect(
      await tenantLegalPagesService.serveByHost({
        host: "x.test",
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
  })
})

describe("saving details", () => {
  test("omitted keeps, null and blank clear, text is trimmed", async () => {
    mocks.findForTenant.mockResolvedValue(
      baseRow({ registeredAddress: "1 Street", registrationNumber: "R-1" }),
    )
    const state = await update({
      legalName: "  Banana Two  ",
      registeredAddress: null,
      registrationNumber: "   ",
    })
    expect(state.details).toEqual({
      legalName: "Banana Two",
      registeredAddress: null,
      countryCode: "VN",
      registrationNumber: null,
      contactEmail: "legal@banana.test",
    })
    expect(mocks.upsert).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        legalName: "Banana Two",
        registeredAddress: null,
      }),
      tx,
    )
  })

  test("a country code is stored upper case", async () => {
    const state = await update({ countryCode: " vn " })
    expect(state.details.countryCode).toBe("VN")
  })

  test("markup and Markdown in a detail are kept as plain text, not interpreted", async () => {
    const hostile = "<script>alert(1)</script> [x](javascript:alert(1)) **b**"
    const state = await update({ legalName: hostile })
    expect(state.details.legalName).toBe(hostile)
  })

  test("a save that changes nothing writes nothing, and a first empty save creates no row", async () => {
    await update({
      legalName: "Banana Agency Co., Ltd",
      contactEmail: "legal@banana.test",
    })
    await update({})
    mocks.findForTenant.mockResolvedValue(
      baseRow({ legalName: null, countryCode: null, contactEmail: null }),
    )
    await update({ legalName: "  ", published: false })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a failed validation writes nothing", async () => {
    mocks.findForTenant.mockResolvedValue(baseRow({ contactEmail: null }))
    await code(update({ published: true }))
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})

describe("publishing", () => {
  test("publishing sets the time, and the state lists live URLs", async () => {
    const state = await update({ published: true })
    expect(state.published).toBe(true)
    expect(state.urls).toEqual({
      terms: "https://app.banana.test/legal/terms",
      privacy: "https://app.banana.test/legal/privacy",
      "cookie-policy": "https://app.banana.test/legal/cookie-policy",
      dpa: "https://app.banana.test/legal/dpa",
    })
    expect(mocks.upsert.mock.calls[0][1].legalPagesPublishedAt).toBeInstanceOf(
      Date,
    )
  })

  test("the URLs are null while unpublished", async () => {
    const state = await tenantLegalPagesService.get({ scope: owner })
    expect(Object.values(state.urls)).toEqual([null, null, null, null])
    expect(state.customDomain).toBe("app.banana.test")
  })

  test("a missing contact email is a 422 that names it", async () => {
    mocks.findForTenant.mockResolvedValue(baseRow({ contactEmail: null }))
    const error = await update({ published: true }).catch((caught) => caught)
    expect(error).toBeInstanceOf(LegalPagesIncompleteException)
    expect(error.missingFields).toEqual(["contactEmail"])
    expect(error.httpStatusCode).toBe(422)
  })

  test("neither legal name nor brand name names legalName; the brand name alone is enough", async () => {
    mocks.findForTenant.mockResolvedValue(
      baseRow({ legalName: null, brandName: null }),
    )
    const error = await update({ published: true }).catch((caught) => caught)
    expect(error.missingFields).toEqual(["legalName"])
    mocks.findForTenant.mockResolvedValue(
      baseRow({ legalName: null, brandName: "Banana" }),
    )
    expect((await update({ published: true })).published).toBe(true)
  })

  test("no active domain is a 409, but unpublishing without one is allowed and unlinks", async () => {
    mocks.findForTenant.mockResolvedValue(baseRow({ domain: null }))
    expect(await code(update({ published: true }))).toBe(
      "legalPagesDomainRequired",
    )
    mocks.findForTenant.mockResolvedValue(
      publishedRow({
        domain: null,
        legalPagesLinkedAt: LINKED_AT,
        contactEmail: null,
        legalName: null,
        brandName: null,
      }),
    )
    const state = await update({ published: false })
    expect(state).toMatchObject({ published: false, linkedOnSignUp: false })
    expect(mocks.upsert.mock.calls[0][1]).toMatchObject({
      legalPagesPublishedAt: null,
      legalPagesLinkedAt: null,
    })
  })

  test("clearing the contact email while published is refused", async () => {
    mocks.findForTenant.mockResolvedValue(publishedRow())
    const error = await update({ contactEmail: null }).catch((caught) => caught)
    expect(error.missingFields).toEqual(["contactEmail"])
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("a published profile whose domain is gone can still be edited", async () => {
    mocks.findForTenant.mockResolvedValue(publishedRow({ domain: null }))
    const state = await update({ registeredAddress: "2 Street" })
    expect(state.published).toBe(true)
    expect(Object.values(state.urls)).toEqual([null, null, null, null])
  })

  test("publishing again keeps the first time and writes nothing", async () => {
    mocks.findForTenant.mockResolvedValue(publishedRow())
    await update({ published: true })
    expect(mocks.upsert).not.toHaveBeenCalled()
  })

  test("linking needs the pages published, in the same call too", async () => {
    expect(await code(update({ linkedOnSignUp: true }))).toBe(
      "legalPagesNotPublished",
    )
    mocks.findForTenant.mockResolvedValue(
      publishedRow({ legalPagesLinkedAt: LINKED_AT }),
    )
    expect(await code(update({ published: false, linkedOnSignUp: true }))).toBe(
      "legalPagesNotPublished",
    )
  })

  test("publish and link together; linking again keeps the first link time; undo clears it", async () => {
    const state = await update({ published: true, linkedOnSignUp: true })
    expect(state.linkedOnSignUp).toBe(true)
    mocks.upsert.mockClear()
    mocks.findForTenant.mockResolvedValue(
      publishedRow({ legalPagesLinkedAt: LINKED_AT }),
    )
    await update({ linkedOnSignUp: true })
    expect(mocks.upsert).not.toHaveBeenCalled()
    await update({ linkedOnSignUp: false })
    expect(mocks.upsert.mock.calls[0][1].legalPagesLinkedAt).toBeNull()
  })

  test("unpublishing keeps the details and always clears the link", async () => {
    mocks.findForTenant.mockResolvedValue(
      publishedRow({ legalPagesLinkedAt: LINKED_AT }),
    )
    const state = await update({ published: false })
    expect(state.linkedOnSignUp).toBe(false)
    expect(state.details.legalName).toBe("Banana Agency Co., Ltd")
  })
})

describe("legalPagesUpdatedAt", () => {
  const UPDATED = new Date("2026-12-10T00:00:00.000Z")

  test("moves when a shown detail changes", async () => {
    mocks.findForTenant.mockResolvedValue(
      baseRow({ legalPagesUpdatedAt: UPDATED }),
    )
    await update({ registeredAddress: "New address" })
    expect(
      mocks.upsert.mock.calls[0][1].legalPagesUpdatedAt.getTime(),
    ).toBeGreaterThan(UPDATED.getTime())
  })

  test("does not move on publish, unpublish or link", async () => {
    mocks.findForTenant.mockResolvedValue(
      baseRow({ legalPagesUpdatedAt: UPDATED }),
    )
    await update({ published: true, linkedOnSignUp: true })
    expect(mocks.upsert.mock.calls[0][1].legalPagesUpdatedAt).toBe(UPDATED)
  })

  test("the page shows the later of the template revision and the detail change", async () => {
    const revisedOn = new Date(legalDocuments.terms.revisedOn)
    const later = new Date(revisedOn.getTime() + 86_400_000)
    const earlier = new Date(revisedOn.getTime() - 86_400_000)
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({ legalPagesUpdatedAt: later }),
    )
    const serve = () =>
      tenantLegalPagesService.serveByHost({
        host: "app.banana.test",
        slug: "terms",
      })
    expect(await serve()).toMatchObject({ lastUpdated: later })
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({ legalPagesUpdatedAt: earlier }),
    )
    expect(await serve()).toMatchObject({ lastUpdated: revisedOn })
    mocks.findByActiveHost.mockResolvedValue(publishedRow())
    expect(await serve()).toMatchObject({ lastUpdated: revisedOn })
  })
})

describe("preview", () => {
  test("uses saved details plus unsaved values, stores nothing, and fills blanks with placeholders", async () => {
    mocks.findForTenant.mockResolvedValue(
      baseRow({ domain: null, contactEmail: null }),
    )
    const document = await tenantLegalPagesService.preview({
      scope: owner,
      input: { document: "privacy", legalName: "Unsaved Co" },
    })
    const text = JSON.stringify(document)
    expect(text).toContain("Unsaved Co")
    expect(text).toContain("[Your privacy contact email]")
    expect(text).toContain("[Your domain]")
    expect(text).not.toContain("Banana Agency Co., Ltd")
    expect(mocks.upsert).not.toHaveBeenCalled()
    expect(mocks.lockById).not.toHaveBeenCalled()
  })
})

describe("serving", () => {
  const serve = (slug = "terms") =>
    tenantLegalPagesService.serveByHost({ host: "app.banana.test", slug })

  test("an unpublished agency domain is told apart from an unknown host", async () => {
    mocks.findByActiveHost.mockResolvedValue(baseRow())
    expect(await serve()).toMatchObject({
      kind: "notPublished",
      brand: { name: "Banana" },
    })
  })

  test("a live page names the agency and never the platform", async () => {
    mocks.findByActiveHost.mockResolvedValue(publishedRow())
    const served = await serve("dpa")
    expect(served.kind).toBe("live")
    const text = JSON.stringify(served)
    expect(text).toContain("Banana Agency Co., Ltd")
    expect(text).not.toMatch(PLATFORM_BRAND_NAMES)
  })

  test("a missing brand name falls back to the legal name, so the header and title are never empty", async () => {
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({ brandName: "  ", legalName: "Banana Agency Co., Ltd" }),
    )
    expect(await serve()).toMatchObject({
      brand: { name: "Banana Agency Co., Ltd" },
    })
    mocks.findByActiveHost.mockResolvedValue(
      baseRow({ brandName: null, legalName: "Banana Agency Co., Ltd" }),
    )
    expect(await serve()).toMatchObject({
      kind: "notPublished",
      brand: { name: "Banana Agency Co., Ltd" },
    })
  })

  test("a published page whose brand name and legal name were both cleared is not served", async () => {
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({ brandName: " ", legalName: null }),
    )
    expect(await serve()).toMatchObject({ kind: "notPublished" })
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({ brandName: null, legalName: "Banana Agency Co., Ltd" }),
    )
    expect(await serve()).toMatchObject({ kind: "live" })
  })

  test("brand assets come from the agency's storage and a missing one is null, never ours", async () => {
    mocks.findByActiveHost.mockResolvedValue(publishedRow())
    expect(await serve()).toMatchObject({
      brand: { logoUrl: null, faviconUrl: null },
    })
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({
        logoDarkPath: "logo-dark.png",
        logoLightPath: "logo-light.png",
        faviconPath: "fav.png",
      }),
    )
    expect(await serve()).toMatchObject({
      brand: {
        logoUrl: "https://app.banana.test/storage/logo-dark.png",
        faviconUrl: "https://app.banana.test/storage/fav.png",
      },
    })
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({
        logoLightPath: "l.png",
        storageUrl: "https://cdn.banana.test/b",
      }),
    )
    expect(await serve()).toMatchObject({
      brand: { logoUrl: "https://cdn.banana.test/b/l.png" },
    })
  })
})

describe("state of a published profile that lost its name", () => {
  test("stays switched on without addresses, asks for the name, and can be switched off", async () => {
    mocks.findForTenant.mockResolvedValue(
      publishedRow({ brandName: null, legalName: null }),
    )
    const state = await tenantLegalPagesService.get({ scope: owner })
    expect(state.published).toBe(true)
    expect(Object.values(state.urls)).toEqual([null, null, null, null])
    expect(state.missingFields).toEqual(["legalName"])
    await expect(
      tenantLegalPagesService.update({
        scope: owner,
        input: { published: false },
      }),
    ).resolves.toMatchObject({ published: false })
  })
})

describe("resolveHostedLinks", () => {
  const links = (host: string | undefined) =>
    tenantLegalPagesService.resolveHostedLinks(host)
  const agencyLinks = () => links("app.banana.test")

  test("linked and live gives the hosted addresses, following the domain the row names", async () => {
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({
        legalPagesLinkedAt: LINKED_AT,
        domain: "new.banana.test",
      }),
    )
    expect(await links("new.banana.test")).toEqual({
      termsOfServiceUrl: "https://new.banana.test/legal/terms",
      policyUrl: "https://new.banana.test/legal/privacy",
    })
    expect(mocks.findByActiveHost).toHaveBeenCalledTimes(1)
  })

  test.each([
    ["published but not linked", publishedRow()],
    ["not published", baseRow()],
    [
      "the root tenant",
      publishedRow({ legalPagesLinkedAt: LINKED_AT, tenantId: "1" }),
    ],
    ["an unknown host or pending domain", null],
  ])("%s gives no hosted links", async (_name, row) => {
    mocks.findByActiveHost.mockResolvedValue(row)
    expect(await agencyLinks()).toBeNull()
  })

  test("a linked page whose names were cleared gives no links until a name is saved", async () => {
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({
        legalPagesLinkedAt: LINKED_AT,
        brandName: null,
        legalName: null,
      }),
    )
    expect(await agencyLinks()).toBeNull()
    mocks.findByActiveHost.mockResolvedValue(
      publishedRow({
        legalPagesLinkedAt: LINKED_AT,
        brandName: null,
        legalName: "Banana Agency Co., Ltd",
      }),
    )
    expect(await agencyLinks()).not.toBeNull()
  })

  test("the platform host and a missing host answer without any query", async () => {
    expect(await links(PLATFORM_HOST)).toBeNull()
    expect(await links(undefined)).toBeNull()
    expect(mocks.findByActiveHost).not.toHaveBeenCalled()
    expect(mocks.hasLicenseFeature).not.toHaveBeenCalled()
  })

  test("without the branding licence there is no query", async () => {
    mocks.hasLicenseFeature.mockResolvedValue(false)
    expect(await agencyLinks()).toBeNull()
    expect(mocks.findByActiveHost).not.toHaveBeenCalled()
  })

  test("self-host never has hosted links and makes no query", async () => {
    mocks.isCloud.mockReturnValue(false)
    expect(await agencyLinks()).toBeNull()
    expect(mocks.findByActiveHost).not.toHaveBeenCalled()
  })
})

describe("input schema", () => {
  test("accepts omitted, null and blank values", () => {
    expect(updateLegalPagesSchema.safeParse({}).success).toBe(true)
    expect(
      legalPagesDetailsSchema.safeParse({
        legalName: null,
        registeredAddress: "",
        countryCode: "",
        registrationNumber: "  ",
        contactEmail: "",
      }).success,
    ).toBe(true)
  })

  test.each([
    ["legalName", "x".repeat(201)],
    ["registeredAddress", "x".repeat(501)],
    ["registrationNumber", "x".repeat(101)],
    ["contactEmail", "not-an-email"],
    ["countryCode", "ZZZ"],
    ["countryCode", "1A"],
    // Codes Intl knows as regions but the country list does not offer.
    ["countryCode", "EU"],
    ["countryCode", "UN"],
    ["countryCode", "SU"],
    ["countryCode", "DD"],
    ["countryCode", "ZZ"],
  ])("rejects %s %s", (field, value) => {
    expect(legalPagesDetailsSchema.safeParse({ [field]: value }).success).toBe(
      false,
    )
  })

  test("accepts every country of the picker list, in any letter case", () => {
    for (const code of getCountries()) {
      for (const input of [code, code.toLowerCase(), ` ${code} `]) {
        expect(
          updateLegalPagesSchema.safeParse({ countryCode: input }).success,
        ).toBe(true)
      }
    }
  })

  test("preview needs one of the four documents", () => {
    expect(previewLegalPagesSchema.safeParse({ document: "dpa" }).success).toBe(
      true,
    )
    expect(
      previewLegalPagesSchema.safeParse({ document: "security" }).success,
    ).toBe(false)
    expect(previewLegalPagesSchema.safeParse({}).success).toBe(false)
  })
})
