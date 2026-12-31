// @vitest-environment node

/**
 * The legal pages service on a real database, through its production entries
 * (`update`, `serveByHost`, `resolveHostedLinks`): the tenant-row lock that
 * keeps concurrent edits, the concurrent first save, a publish racing a
 * suspension, and what a host serves right after a domain is removed or moved.
 * Only the deployment switches (cloud, licence) and the owner-to-tenant lookup
 * (a plain read instead of the Redis cache) are replaced. Rows are committed,
 * so every case deletes what it created. Skipped unless `DATABASE_URL` points
 * at a reachable, migrated database.
 */

import { db, eq, inArray } from "@chatbotx.io/database/client"
import {
  customDomainModel,
  tenantBusinessProfileModel,
  tenantModel,
  userModel,
} from "@chatbotx.io/database/schema"
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest"
import { realDatabaseUrl } from "../helpers/conversion-seed"

vi.mock("../../src/keys", () => ({ isCloud: () => true }))
vi.mock("../../src/user/entitlements", () => ({
  hasLicenseFeature: async () => true,
}))
vi.mock("../../src/enterprise/tenant", async () => {
  const { tenantRepository } = await import(
    "@chatbotx.io/database/repositories"
  )
  return {
    resolveTenantAdminScope: async (scope: { ownerId: string }) =>
      (await tenantRepository.findByOwner(scope.ownerId))?.id ?? null,
  }
})
vi.mock("../../src/integration-context/keys", () => ({
  integrationContextEnv: () => ({
    NEXT_PUBLIC_BUILDER_URL: "https://app.platform.test",
    NEXT_PUBLIC_STORAGE_URL: undefined,
  }),
}))

const { tenantLegalPagesService } = await import(
  "../../src/enterprise/tenant-legal-pages/service"
)

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const createdUserIds: string[] = []
const createdTenantIds: string[] = []
let sequence = 0

const createAgency = async () => {
  sequence += 1
  const name = `lp-${sequence}-${suffix}`
  const [owner] = await db
    .insert(userModel)
    .values({ email: `${name}@example.test` })
    .returning({ id: userModel.id })
  createdUserIds.push(owner.id)
  const [tenant] = await db
    .insert(tenantModel)
    .values({ ownerId: owner.id, status: "active", brandName: `Brand ${name}` })
    .returning({ id: tenantModel.id })
  createdTenantIds.push(tenant.id)
  const domain = `${name}.example.test`
  await db
    .insert(customDomainModel)
    .values({ tenantId: tenant.id, domain, status: "active" })
  return {
    tenantId: tenant.id,
    domain,
    scope: { kind: "owner", ownerId: owner.id } as const,
  }
}

const profileOf = async (tenantId: string) =>
  await db
    .select()
    .from(tenantBusinessProfileModel)
    .where(eq(tenantBusinessProfileModel.tenantId, tenantId))

describe.skipIf(!realDatabaseUrl())("tenant legal pages (database)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterAll(async () => {
    if (createdTenantIds.length > 0) {
      await db
        .delete(userModel)
        .where(inArray(userModel.tenantId, createdTenantIds))
      await db
        .delete(tenantModel)
        .where(inArray(tenantModel.id, createdTenantIds))
    }
    if (createdUserIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, createdUserIds))
    }
  })

  test("two concurrent first saves of different fields both survive in one row", async () => {
    const agency = await createAgency()
    await Promise.all([
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { legalName: "Concurrent Co" },
      }),
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { contactEmail: "legal@concurrent.test" },
      }),
    ])
    const rows = await profileOf(agency.tenantId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      legalName: "Concurrent Co",
      contactEmail: "legal@concurrent.test",
    })
  })

  test("concurrent edits to different fields of an existing profile both keep", async () => {
    const agency = await createAgency()
    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: { legalName: "Base Co", contactEmail: "legal@base.test" },
    })
    await Promise.all([
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { registeredAddress: "12 Nguyen Hue" },
      }),
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { countryCode: "vn" },
      }),
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { registrationNumber: "R-42" },
      }),
    ])
    expect((await profileOf(agency.tenantId))[0]).toMatchObject({
      legalName: "Base Co",
      registeredAddress: "12 Nguyen Hue",
      countryCode: "VN",
      registrationNumber: "R-42",
    })
  })

  test("publish, serve, link, unpublish: each visible on the next request", async () => {
    const agency = await createAgency()
    const serve = () =>
      tenantLegalPagesService.serveByHost({
        host: agency.domain,
        slug: "terms",
      })
    expect((await serve()).kind).toBe("notPublished")

    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: {
        legalName: "Live Co",
        contactEmail: "legal@live.test",
        published: true,
      },
    })
    const live = await serve()
    expect(live.kind).toBe("live")
    expect(JSON.stringify(live)).toContain("Live Co")

    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: { linkedOnSignUp: true },
    })
    expect(
      await tenantLegalPagesService.resolveHostedLinks(agency.domain),
    ).toEqual({
      termsOfServiceUrl: `https://${agency.domain}/legal/terms`,
      policyUrl: `https://${agency.domain}/legal/privacy`,
    })

    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: { published: false },
    })
    expect((await serve()).kind).toBe("notPublished")
    expect(
      await tenantLegalPagesService.resolveHostedLinks(agency.domain),
    ).toBeNull()
    expect((await profileOf(agency.tenantId))[0].legalPagesLinkedAt).toBeNull()
  })

  test("a removed domain stops serving and linking at once, and unpublishing still works", async () => {
    const agency = await createAgency()
    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: {
        legalName: "Gone Co",
        contactEmail: "legal@gone.test",
        published: true,
        linkedOnSignUp: true,
      },
    })
    await db
      .delete(customDomainModel)
      .where(eq(customDomainModel.tenantId, agency.tenantId))
    expect(
      await tenantLegalPagesService.serveByHost({
        host: agency.domain,
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
    expect(
      await tenantLegalPagesService.resolveHostedLinks(agency.domain),
    ).toBeNull()
    const state = await tenantLegalPagesService.update({
      scope: agency.scope,
      input: { published: false },
    })
    expect(state).toMatchObject({ published: false, linkedOnSignUp: false })
  })

  test("a domain moved to another agency names the new agency only", async () => {
    const first = await createAgency()
    const second = await createAgency()
    await tenantLegalPagesService.update({
      scope: first.scope,
      input: {
        legalName: "First Co",
        contactEmail: "a@first.test",
        published: true,
      },
    })
    await db
      .delete(customDomainModel)
      .where(eq(customDomainModel.tenantId, first.tenantId))
    await db
      .update(customDomainModel)
      .set({ domain: first.domain })
      .where(eq(customDomainModel.tenantId, second.tenantId))
    const served = await tenantLegalPagesService.serveByHost({
      host: first.domain,
      slug: "terms",
    })
    expect(served.kind).toBe("notPublished")
    expect(JSON.stringify(served)).not.toContain("First Co")
  })

  test("a suspended tenant serves nothing and its owner is refused; reactivation restores it", async () => {
    const agency = await createAgency()
    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: {
        legalName: "Sus Co",
        contactEmail: "legal@sus.test",
        published: true,
      },
    })
    await db
      .update(tenantModel)
      .set({ status: "suspended" })
      .where(eq(tenantModel.id, agency.tenantId))
    expect(
      await tenantLegalPagesService.serveByHost({
        host: agency.domain,
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
    await expect(
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { legalName: "X" },
      }),
    ).rejects.toMatchObject({ code: "legalPagesNotAvailable" })
    await db
      .update(tenantModel)
      .set({ status: "active" })
      .where(eq(tenantModel.id, agency.tenantId))
    expect(
      (
        await tenantLegalPagesService.serveByHost({
          host: agency.domain,
          slug: "terms",
        })
      ).kind,
    ).toBe("live")
  })

  test.each([
    0, 1, 2, 3, 4,
  ])("a publish racing a suspension never leaves a page serving (run %i)", async () => {
    const agency = await createAgency()
    await tenantLegalPagesService.update({
      scope: agency.scope,
      input: { legalName: "Race Co", contactEmail: "legal@race.test" },
    })
    const [publish] = await Promise.allSettled([
      tenantLegalPagesService.update({
        scope: agency.scope,
        input: { published: true },
      }),
      db
        .update(tenantModel)
        .set({ status: "suspended" })
        .where(eq(tenantModel.id, agency.tenantId)),
    ])
    if (publish.status === "rejected") {
      expect(publish.reason).toMatchObject({ code: "legalPagesNotAvailable" })
      expect(
        (await profileOf(agency.tenantId))[0].legalPagesPublishedAt,
      ).toBeNull()
    }
    expect(
      await tenantLegalPagesService.serveByHost({
        host: agency.domain,
        slug: "terms",
      }),
    ).toEqual({ kind: "notFound" })
  })

  test("agency B never sees or changes agency A", async () => {
    const a = await createAgency()
    const b = await createAgency()
    await tenantLegalPagesService.update({
      scope: a.scope,
      input: {
        legalName: "Agency A",
        contactEmail: "a@a.test",
        published: true,
      },
    })
    await tenantLegalPagesService.update({
      scope: b.scope,
      input: { legalName: "Agency B" },
    })
    expect(
      (await tenantLegalPagesService.get({ scope: b.scope })).details.legalName,
    ).toBe("Agency B")
    expect((await profileOf(a.tenantId))[0].legalName).toBe("Agency A")
    expect(
      JSON.stringify(
        await tenantLegalPagesService.serveByHost({
          host: b.domain,
          slug: "terms",
        }),
      ),
    ).not.toContain("Agency A")
  })
})
