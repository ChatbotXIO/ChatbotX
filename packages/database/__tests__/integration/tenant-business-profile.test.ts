// @vitest-environment node

/**
 * `TenantBusinessProfile` against a real, migrated database: the publishable
 * CHECK, the cascade, the tenant-row lock that serialises writers, the
 * concurrent first save, and the host query the public pages are served from.
 * Rows are committed (concurrent sessions must see them), so each case removes
 * what it created. Skipped unless `DATABASE_URL` points at a reachable
 * database with the `tenant_business_profile` migration applied.
 */

import { afterAll, describe, expect, test } from "vitest"
import { type DatabaseClient, db, eq, inArray } from "../../src/client"
import { tenantRepository } from "../../src/repositories/tenant"
import {
  type TenantBusinessProfileValues,
  tenantBusinessProfileRepository,
} from "../../src/repositories/tenant/business-profile-repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const createdUserIds: string[] = []
const createdTenantIds: string[] = []

const EMPTY_VALUES: TenantBusinessProfileValues = {
  legalName: null,
  registeredAddress: null,
  countryCode: null,
  registrationNumber: null,
  contactEmail: null,
  legalPagesPublishedAt: null,
  legalPagesLinkedAt: null,
  legalPagesUpdatedAt: null,
}
const NOW = new Date("2026-12-30T00:00:00.000Z")
// Postgres SQLSTATE lock_not_available, raised when `lock_timeout` expires.
const LOCK_NOT_AVAILABLE = "55P03"
const PUBLISHABLE_CHECK_VIOLATION = {
  cause: { constraint: "TenantBusinessProfile_publishable_check" },
}

interface TenantFixtureOptions {
  domainStatus?: "active" | "pending"
  status?: "active" | "suspended"
}

let sequence = 0
const createTenant = async (options: TenantFixtureOptions = {}) => {
  sequence += 1
  const name = `bp-${sequence}-${suffix}`
  const [owner] = await db
    .insert(schema.userModel)
    .values({ email: `${name}@example.test` })
    .returning({ id: schema.userModel.id })
  createdUserIds.push(owner.id)
  const [tenant] = await db
    .insert(schema.tenantModel)
    .values({
      ownerId: owner.id,
      status: options.status ?? "active",
      brandName: `Brand ${name}`,
    })
    .returning({ id: schema.tenantModel.id })
  createdTenantIds.push(tenant.id)
  const domain = `${name}.example.test`
  await db.insert(schema.customDomainModel).values({
    tenantId: tenant.id,
    domain,
    status: options.domainStatus ?? "active",
  })
  return { tenantId: tenant.id, ownerId: owner.id, domain }
}

/** The stored profile row itself (null when none), read straight from the table. */
const readProfile = async (tenantId: string, client: DatabaseClient = db) => {
  const [row] = await client
    .select()
    .from(schema.tenantBusinessProfileModel)
    .where(eq(schema.tenantBusinessProfileModel.tenantId, tenantId))
  return row ?? null
}

describe.skipIf(!databaseUrl)("TenantBusinessProfile", () => {
  afterAll(async () => {
    if (createdTenantIds.length > 0) {
      // Users that reference a tenant (RESTRICT) go first; Profile and
      // CustomDomain rows cascade with the tenant.
      await db
        .delete(schema.userModel)
        .where(inArray(schema.userModel.tenantId, createdTenantIds))
      await db
        .delete(schema.tenantModel)
        .where(inArray(schema.tenantModel.id, createdTenantIds))
    }
    if (createdUserIds.length > 0) {
      await db
        .delete(schema.userModel)
        .where(inArray(schema.userModel.id, createdUserIds))
    }
  })

  describe("publishable CHECK", () => {
    test("rejects a published profile without a contact email", async () => {
      const { tenantId } = await createTenant()
      await expect(
        tenantBusinessProfileRepository.upsert(tenantId, {
          ...EMPTY_VALUES,
          legalPagesPublishedAt: NOW,
        }),
      ).rejects.toMatchObject(PUBLISHABLE_CHECK_VIOLATION)
      expect(await readProfile(tenantId)).toBe(null)
    })

    test("rejects an update that unpublishes nothing but clears the email", async () => {
      const { tenantId } = await createTenant()
      await tenantBusinessProfileRepository.upsert(tenantId, {
        ...EMPTY_VALUES,
        contactEmail: "legal@example.test",
        legalPagesPublishedAt: NOW,
      })
      await expect(
        tenantBusinessProfileRepository.upsert(tenantId, {
          ...EMPTY_VALUES,
          legalPagesPublishedAt: NOW,
        }),
      ).rejects.toMatchObject(PUBLISHABLE_CHECK_VIOLATION)
      const kept = await readProfile(tenantId)
      expect(kept?.contactEmail).toBe("legal@example.test")
    })

    test("rejects linked on the sign-up page without published", async () => {
      const { tenantId } = await createTenant()
      await expect(
        tenantBusinessProfileRepository.upsert(tenantId, {
          ...EMPTY_VALUES,
          contactEmail: "legal@example.test",
          legalPagesLinkedAt: NOW,
        }),
      ).rejects.toMatchObject(PUBLISHABLE_CHECK_VIOLATION)
    })

    test("accepts a draft without an email, and published plus linked with one", async () => {
      const { tenantId } = await createTenant()
      await tenantBusinessProfileRepository.upsert(tenantId, EMPTY_VALUES)
      const published = await tenantBusinessProfileRepository.upsert(tenantId, {
        ...EMPTY_VALUES,
        contactEmail: "legal@example.test",
        legalPagesPublishedAt: NOW,
        legalPagesLinkedAt: NOW,
      })
      expect(published.legalPagesLinkedAt).toEqual(NOW)
    })
  })

  test("deleting the tenant deletes its profile", async () => {
    const { tenantId } = await createTenant()
    await tenantBusinessProfileRepository.upsert(tenantId, EMPTY_VALUES)
    await db
      .delete(schema.tenantModel)
      .where(eq(schema.tenantModel.id, tenantId))
    expect(await readProfile(tenantId)).toBe(null)
  })

  describe("saving", () => {
    test("concurrent first saves without the lock still end in one row", async () => {
      const { tenantId } = await createTenant()
      await Promise.all(
        ["A", "B", "C", "D"].map((legalName) =>
          tenantBusinessProfileRepository.upsert(tenantId, {
            ...EMPTY_VALUES,
            legalName,
          }),
        ),
      )
      const rows = await db
        .select()
        .from(schema.tenantBusinessProfileModel)
        .where(eq(schema.tenantBusinessProfileModel.tenantId, tenantId))
      expect(rows).toHaveLength(1)
    })
  })

  describe("tenantRepository.lockById", () => {
    test("is true for an existing tenant and false for an unknown one", async () => {
      const { tenantId } = await createTenant()
      const found = await db.transaction((tx) =>
        tenantRepository.lockById(tenantId, tx),
      )
      expect(found).toBe(true)
      const missing = await db.transaction((tx) =>
        tenantRepository.lockById("9000000000000000", tx),
      )
      expect(missing).toBe(false)
    })

    test("blocks a second transaction until the first one ends", async () => {
      const { tenantId } = await createTenant()
      let releaseFirst: () => void = () => undefined
      const firstMayEnd = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      let firstHoldsLock: () => void = () => undefined
      const lockHeld = new Promise<void>((resolve) => {
        firstHoldsLock = resolve
      })
      const first = db.transaction(async (tx) => {
        await tenantRepository.lockById(tenantId, tx)
        firstHoldsLock()
        await firstMayEnd
      })
      await lockHeld

      try {
        const whileHeld = db.transaction(async (tx) => {
          await tx.execute(`SET LOCAL lock_timeout = '300ms'`)
          await tenantRepository.lockById(tenantId, tx)
        })
        await expect(whileHeld).rejects.toMatchObject({
          cause: { code: LOCK_NOT_AVAILABLE },
        })
      } finally {
        releaseFirst()
      }
      await first
      const afterRelease = await db.transaction((tx) =>
        tenantRepository.lockById(tenantId, tx),
      )
      expect(afterRelease).toBe(true)
    })

    test("does not block a user insert that references the tenant", async () => {
      const { tenantId } = await createTenant()
      let releaseLocker: () => void = () => undefined
      const lockerMayEnd = new Promise<void>((resolve) => {
        releaseLocker = resolve
      })
      let lockerHoldsLock: () => void = () => undefined
      const lockHeld = new Promise<void>((resolve) => {
        lockerHoldsLock = resolve
      })
      const locker = db.transaction(async (tx) => {
        await tenantRepository.lockById(tenantId, tx)
        lockerHoldsLock()
        await lockerMayEnd
      })
      await lockHeld

      try {
        const inserted = await db.transaction(async (tx) => {
          await tx.execute(`SET LOCAL lock_timeout = '300ms'`)
          const [user] = await tx
            .insert(schema.userModel)
            .values({
              email: `member-${suffix}-${sequence}@example.test`,
              tenantId,
            })
            .returning({ id: schema.userModel.id })
          createdUserIds.push(user.id)
          return user
        })
        expect(inserted.id).toBeTruthy()
      } finally {
        releaseLocker()
      }
      await locker
    })
  })

  describe("findByActiveHost", () => {
    const publishedProfile: TenantBusinessProfileValues = {
      ...EMPTY_VALUES,
      legalName: "Banana Agency Co., Ltd",
      contactEmail: "legal@example.test",
      legalPagesPublishedAt: NOW,
      legalPagesUpdatedAt: NOW,
    }

    test("an unknown host is null", async () => {
      expect(
        await tenantBusinessProfileRepository.findByActiveHost(
          `nobody-${suffix}.example.test`,
        ),
      ).toBe(null)
    })

    test("a pending domain is null even with a published profile", async () => {
      const { tenantId, domain } = await createTenant({
        domainStatus: "pending",
      })
      await tenantBusinessProfileRepository.upsert(tenantId, publishedProfile)
      expect(
        await tenantBusinessProfileRepository.findByActiveHost(domain),
      ).toBe(null)
    })

    test("a suspended tenant is null even with a published profile", async () => {
      const { tenantId, domain } = await createTenant({ status: "suspended" })
      await tenantBusinessProfileRepository.upsert(tenantId, publishedProfile)
      expect(
        await tenantBusinessProfileRepository.findByActiveHost(domain),
      ).toBe(null)
    })

    test("an agency domain with no profile is found with every profile field null", async () => {
      const { tenantId, domain } = await createTenant()
      const found =
        await tenantBusinessProfileRepository.findByActiveHost(domain)
      expect(found).toMatchObject({
        tenantId,
        domain,
        legalName: null,
        contactEmail: null,
        legalPagesPublishedAt: null,
      })
    })

    test("an unpublished profile is found with publishedAt null", async () => {
      const { tenantId, domain } = await createTenant()
      await tenantBusinessProfileRepository.upsert(tenantId, {
        ...EMPTY_VALUES,
        legalName: "Draft Co",
      })
      const found =
        await tenantBusinessProfileRepository.findByActiveHost(domain)
      expect(found).toMatchObject({
        legalName: "Draft Co",
        legalPagesPublishedAt: null,
      })
    })

    test("a published profile returns the profile and the tenant branding", async () => {
      const { tenantId, domain } = await createTenant()
      await db
        .update(schema.tenantModel)
        .set({
          logoLightPath: "logo-light.png",
          logoDarkPath: "logo-dark.png",
          faviconPath: "favicon.png",
        })
        .where(eq(schema.tenantModel.id, tenantId))
      await tenantBusinessProfileRepository.upsert(tenantId, publishedProfile)
      const found =
        await tenantBusinessProfileRepository.findByActiveHost(domain)
      expect(found).toMatchObject({
        tenantId,
        domain,
        legalName: "Banana Agency Co., Ltd",
        contactEmail: "legal@example.test",
        legalPagesPublishedAt: NOW,
        logoLightPath: "logo-light.png",
        logoDarkPath: "logo-dark.png",
        faviconPath: "favicon.png",
      })
      expect(found?.brandName).toContain("Brand bp-")
    })

    test("a host reassigned to another tenant names the new tenant", async () => {
      const first = await createTenant()
      const second = await createTenant()
      await tenantBusinessProfileRepository.upsert(
        first.tenantId,
        publishedProfile,
      )
      await db
        .delete(schema.customDomainModel)
        .where(eq(schema.customDomainModel.tenantId, first.tenantId))
      await db
        .update(schema.customDomainModel)
        .set({ domain: first.domain })
        .where(eq(schema.customDomainModel.tenantId, second.tenantId))
      const found = await tenantBusinessProfileRepository.findByActiveHost(
        first.domain,
      )
      expect(found?.tenantId).toBe(second.tenantId)
      expect(found?.legalPagesPublishedAt).toBe(null)
    })
  })
})
