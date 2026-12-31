import { describe, expect, test, vi } from "vitest"

/**
 * Hoisted mock handles. `vi.mock` factories run before module top-level, so any
 * value a factory references must be created with `vi.hoisted`.
 */
const {
  checksSchema,
  findActiveByDomain,
  listActiveDomains,
  dbLimit,
  dbWhere,
  registerSchemaCheck,
  schemaCheckFor,
  tenantFindById,
} = vi.hoisted(() => ({
  checksSchema: vi.fn(() => true),
  findActiveByDomain: vi.fn(),
  listActiveDomains: vi.fn(),
  dbLimit: vi.fn(),
  dbWhere: vi.fn(),
  registerSchemaCheck: vi.fn(),
  schemaCheckFor: vi.fn(),
  tenantFindById: vi.fn(),
}))

vi.mock("@better-auth/core/db/internal", () => ({
  checksSchema,
  registerSchemaCheck,
  schemaCheckFor,
}))

// Replace the DB client with a tiny stub: a select-chain whose terminal
// `.limit()` resolves to whatever a test queues (used by
// resolveTenantFromOAuthState). Tenant lookups go through the (mocked)
// `tenantService.findById`, so no `db.query` stub is needed. Avoids any real
// Postgres connection.
vi.mock("@chatbotx.io/database/client", () => {
  const chain = {
    from: () => chain,
    where: (clause: unknown) => {
      dbWhere(clause)
      return chain
    },
    limit: dbLimit,
  }
  return {
    db: {
      select: () => chain,
    },
    eq: (column: unknown, value: unknown) => ({ column, value }),
  }
})

// The root tenant sentinel must match the real schema value.
vi.mock("@chatbotx.io/database/schema", () => ({
  ROOT_TENANT_ID: "1",
  tenantModel: {},
  verificationModel: {},
}))

// `@chatbotx.io/business` is fully stubbed so importing the auth modules never
// pulls the real service graph. Only `customDomainService.findActiveByDomain` is
// exercised (via `resolveTenantByDomain`).
vi.mock("@chatbotx.io/business/custom-domain", () => ({
  customDomainService: { findActiveByDomain, listActiveDomains },
}))
vi.mock("@chatbotx.io/business/platform-credential", () => ({
  platformCredentialService: {
    findDecryptedPlatform: vi.fn(),
    findPlatform: vi.fn(),
  },
}))
vi.mock("@chatbotx.io/business/platform/settings", () => ({
  resolveTenantSettingsByDomain: vi.fn(),
}))
vi.mock("@chatbotx.io/business/tenant", () => ({
  tenantService: {
    findById: tenantFindById,
    // Every tenant here has sign-up switched off.
    isSignUpDisabled: vi.fn().mockResolvedValue(true),
  },
}))
vi.mock("@chatbotx.io/business/invitation", () => ({}))
vi.mock("@chatbotx.io/business/account-api-token", () => ({
  accountApiTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/device-token", () => ({
  deviceTokenService: { deleteAllForUser: vi.fn() },
}))
vi.mock("@chatbotx.io/business/mobile-auth", () => ({}))
vi.mock("@chatbotx.io/business/platform/smtp", () => ({}))
vi.mock("@chatbotx.io/business/user-quota", () => ({}))
vi.mock("@chatbotx.io/business/quota-enforcement", () => ({}))
vi.mock("@chatbotx.io/business/user", () => ({}))
vi.mock("@chatbotx.io/business/workspace", () => ({}))

import { createTenantScopedAdapter } from "../src/server"
import { isSignUpAllowed } from "../src/signup-gate"
import {
  getTenantId,
  isProvisionedByOwner,
  resolveOAuthStateCallbackURL,
  resolveTenantByDomain,
  resolveTenantFromOAuthState,
  resolveTenantOwnerId,
  withTenant,
} from "../src/tenant-context"

const ROOT = "1"

type WhereClause = { field: string; value: unknown }
type AdapterCall = {
  model: string
  where?: WhereClause[]
  data?: Record<string, unknown>
}

describe("withTenant / getTenantId", () => {
  test("defaults to the root tenant when nothing is bound", () => {
    expect(getTenantId()).toBe(ROOT)
  })

  test("binds a tenant for the duration of the callback and restores after", async () => {
    const seen = await withTenant("42", () => {
      expect(getTenantId()).toBe("42")
      return Promise.resolve(getTenantId())
    })
    expect(seen).toBe("42")
    expect(getTenantId()).toBe(ROOT)
  })

  test("the provisionedByOwner flag is off by default", () => {
    expect(isProvisionedByOwner()).toBe(false)
    withTenant("42", () => {
      expect(isProvisionedByOwner()).toBe(false)
    })
  })

  test("keeps the provisionedByOwner flag across awaits and drops it after", async () => {
    await withTenant(
      "42",
      async () => {
        await Promise.resolve()
        expect(isProvisionedByOwner()).toBe(true)
      },
      { provisionedByOwner: true },
    )
    expect(isProvisionedByOwner()).toBe(false)
  })

  test("a nested withTenant does not inherit the provisionedByOwner flag", () => {
    withTenant(
      "42",
      () => {
        withTenant("43", () => {
          expect(isProvisionedByOwner()).toBe(false)
        })
        expect(isProvisionedByOwner()).toBe(true)
      },
      { provisionedByOwner: true },
    )
  })

  test("the sign-up gate reads the flag from the bound context", async () => {
    await expect(withTenant("42", () => isSignUpAllowed(null))).resolves.toBe(
      false,
    )
    await expect(
      withTenant("42", () => isSignUpAllowed(null), {
        provisionedByOwner: true,
      }),
    ).resolves.toBe(true)
  })

  test("the root tenant has no owner, so the flag is ignored there", () => {
    withTenant(ROOT, () => expect(isProvisionedByOwner()).toBe(false), {
      provisionedByOwner: true,
    })
  })
})

describe("resolveTenantOwnerId", () => {
  test("returns null for the root tenant without hitting the DB", async () => {
    expect(await resolveTenantOwnerId(ROOT)).toBeNull()
    expect(tenantFindById).not.toHaveBeenCalled()
  })

  test("returns the tenant's owner id", async () => {
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })
    expect(await resolveTenantOwnerId("400")).toBe("200")
  })

  test("returns null when the tenant is not found", async () => {
    tenantFindById.mockResolvedValueOnce(undefined)
    expect(await resolveTenantOwnerId("999")).toBeNull()
  })
})

describe("resolveOAuthStateCallbackURL", () => {
  test("returns null without hitting the DB when state is missing", async () => {
    expect(await resolveOAuthStateCallbackURL(null)).toBeNull()
    expect(await resolveOAuthStateCallbackURL(undefined)).toBeNull()
    expect(await resolveOAuthStateCallbackURL("")).toBeNull()
    expect(dbLimit).not.toHaveBeenCalled()
  })

  test("returns the stored callbackURL", async () => {
    dbLimit.mockResolvedValue([
      {
        value: JSON.stringify({ callbackURL: "https://reseller.com/welcome" }),
      },
    ])
    expect(await resolveOAuthStateCallbackURL("state-token")).toBe(
      "https://reseller.com/welcome",
    )
  })

  test("looks the row up by better-auth 1.7's prefixed state identifier", async () => {
    dbLimit.mockResolvedValue([])
    await resolveOAuthStateCallbackURL("state-token")
    expect(dbWhere).toHaveBeenCalledWith(
      expect.objectContaining({ value: "auth-state:state-token" }),
    )
  })

  test("returns null when the row is missing, corrupt, or has no callbackURL", async () => {
    dbLimit.mockResolvedValueOnce([])
    expect(await resolveOAuthStateCallbackURL("missing")).toBeNull()

    dbLimit.mockResolvedValueOnce([{ value: "not-json" }])
    expect(await resolveOAuthStateCallbackURL("corrupt")).toBeNull()

    dbLimit.mockResolvedValueOnce([
      { value: JSON.stringify({ codeVerifier: "x" }) },
    ])
    expect(await resolveOAuthStateCallbackURL("no-cb")).toBeNull()
  })
})

describe("resolveTenantByDomain", () => {
  test("returns the root tenant without hitting the DB when no domain", async () => {
    expect(await resolveTenantByDomain(null)).toBe(ROOT)
    expect(await resolveTenantByDomain(undefined)).toBe(ROOT)
    expect(await resolveTenantByDomain("")).toBe(ROOT)
    expect(findActiveByDomain).not.toHaveBeenCalled()
  })

  test("returns the root tenant when no active custom domain matches", async () => {
    findActiveByDomain.mockResolvedValueOnce(undefined)
    expect(await resolveTenantByDomain("unknown.com")).toBe(ROOT)
  })

  test("returns the tenant for an active domain on an active tenant", async () => {
    findActiveByDomain.mockResolvedValueOnce({ tenantId: "42" })
    tenantFindById.mockResolvedValueOnce({ status: "active" })
    expect(await resolveTenantByDomain("reseller.com")).toBe("42")
  })

  test("falls back to the root tenant when the tenant is suspended", async () => {
    findActiveByDomain.mockResolvedValueOnce({ tenantId: "42" })
    tenantFindById.mockResolvedValueOnce({ status: "suspended" })
    expect(await resolveTenantByDomain("reseller.com")).toBe(ROOT)
  })
})

describe("resolveTenantFromOAuthState", () => {
  test("returns the root tenant without hitting the DB when state is missing", async () => {
    expect(await resolveTenantFromOAuthState(null)).toBe(ROOT)
    expect(await resolveTenantFromOAuthState(undefined)).toBe(ROOT)
    expect(await resolveTenantFromOAuthState("")).toBe(ROOT)
    expect(dbLimit).not.toHaveBeenCalled()
  })

  test("maps the stored callbackURL origin back to the tenant", async () => {
    dbLimit.mockResolvedValue([
      {
        value: JSON.stringify({ callbackURL: "https://reseller.com/welcome" }),
      },
    ])
    findActiveByDomain.mockResolvedValue({ tenantId: "42" })
    tenantFindById.mockResolvedValue({ status: "active" })

    expect(await resolveTenantFromOAuthState("state-token")).toBe("42")
    expect(findActiveByDomain).toHaveBeenCalledWith("reseller.com")
  })

  test("returns the root tenant when the state row is not found", async () => {
    dbLimit.mockResolvedValue([])
    expect(await resolveTenantFromOAuthState("missing")).toBe(ROOT)
  })

  test("returns the root tenant when the stored value is not valid JSON", async () => {
    dbLimit.mockResolvedValue([{ value: "not-json" }])
    expect(await resolveTenantFromOAuthState("corrupt")).toBe(ROOT)
  })

  test("returns the root tenant when the state carries no callbackURL", async () => {
    dbLimit.mockResolvedValue([
      { value: JSON.stringify({ codeVerifier: "x" }) },
    ])
    expect(await resolveTenantFromOAuthState("no-cb")).toBe(ROOT)
  })

  test("returns the root tenant when the callbackURL host is not a known domain", async () => {
    dbLimit.mockResolvedValue([
      { value: JSON.stringify({ callbackURL: "https://platform.host/x" }) },
    ])
    findActiveByDomain.mockResolvedValue(undefined)
    expect(await resolveTenantFromOAuthState("unknown")).toBe(ROOT)
  })
})

describe("tenant-scoped adapter", () => {
  const buildScoped = () => {
    const create = vi.fn((data: AdapterCall) => Promise.resolve(data.data))
    const findOne = vi.fn()
    const findMany = vi.fn(() => Promise.resolve([]))
    const count = vi.fn(() => Promise.resolve(0))
    // Mirror better-auth's "as-is" transaction (used when the DB adapter has no
    // real transaction support): it hands the base adapter back as `trx`. The
    // wrapper must re-wrap that `trx` so writes inside it stay tenant-stamped.
    const baseAdapter = {
      create,
      findOne,
      findMany,
      count,
      transaction: (cb: (trx: unknown) => unknown) => cb(baseAdapter),
    }
    const baseFactory = () => baseAdapter

    const scoped = createTenantScopedAdapter(
      baseFactory as unknown as Parameters<typeof createTenantScopedAdapter>[0],
    )({} as never) as unknown as {
      create: (d: AdapterCall) => Promise<unknown>
      findOne: (d: AdapterCall) => Promise<unknown>
      findMany: (d: AdapterCall) => Promise<unknown>
      count: (d: AdapterCall) => Promise<unknown>
      transaction: (
        cb: (trx: { create: (d: AdapterCall) => Promise<unknown> }) => unknown,
      ) => Promise<unknown>
    }

    return { baseAdapter, scoped, create, findOne, findMany, count }
  }

  test("preserves Better Auth schema validation after wrapping the adapter", () => {
    const check = vi.fn()
    schemaCheckFor.mockReturnValueOnce(check)

    const { baseAdapter, scoped } = buildScoped()

    expect(registerSchemaCheck).toHaveBeenCalledWith(scoped, check, {
      runtimeEnabled: true,
    })
    expect(schemaCheckFor).toHaveBeenCalledWith(baseAdapter)
    expect(checksSchema).toHaveBeenCalled()
  })

  test("stamps tenantId from the bound tenant on user inserts", async () => {
    const { scoped, create } = buildScoped()

    await withTenant("42", () =>
      scoped.create({ model: "user", data: { email: "a@b.com" } }),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "user",
        data: { email: "a@b.com", tenantId: "42" },
      }),
    )
  })

  test("stamps the root tenant on user inserts outside any tenant", async () => {
    const { scoped, create } = buildScoped()

    await scoped.create({ model: "user", data: { email: "a@b.com" } })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { email: "a@b.com", tenantId: ROOT },
      }),
    )
  })

  test("stamps tenantId on inserts made through a transaction's trx adapter", async () => {
    const { scoped, create } = buildScoped()

    // Reproduces the real flow: better-auth creates the user inside
    // `runWithTransaction`, then writes via the `trx` adapter it receives. Without
    // re-wrapping that trx, the insert would skip the stamp and fall to the
    // root-tenant default.
    await withTenant("42", () =>
      scoped.transaction((trx) =>
        trx.create({ model: "user", data: { email: "a@b.com" } }),
      ),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "user",
        data: { email: "a@b.com", tenantId: "42" },
      }),
    )
  })

  test("stamps tenantId on account inserts", async () => {
    const { scoped, create } = buildScoped()

    await withTenant("42", () =>
      scoped.create({
        model: "account",
        data: { accountId: "g-1", providerId: "google", userId: "7" },
      }),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "account",
        data: {
          accountId: "g-1",
          providerId: "google",
          userId: "7",
          tenantId: "42",
        },
      }),
    )
  })

  test("stamps ROOT_TENANT_ID on an account insert linking to the bound tenant's owner", async () => {
    const { scoped, create } = buildScoped()
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })

    await withTenant("42", () =>
      scoped.create({
        model: "account",
        data: { accountId: "g-1", providerId: "google", userId: "200" },
      }),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "account",
        data: {
          accountId: "g-1",
          providerId: "google",
          userId: "200",
          tenantId: ROOT,
        },
      }),
    )
  })

  test("stamps the bound tenant on an account insert for a non-owner userId", async () => {
    const { scoped, create } = buildScoped()
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })

    await withTenant("42", () =>
      scoped.create({
        model: "account",
        data: { accountId: "g-2", providerId: "google", userId: "7" },
      }),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "account",
        data: {
          accountId: "g-2",
          providerId: "google",
          userId: "7",
          tenantId: "42",
        },
      }),
    )
  })

  test("does not touch inserts for non-user/account models", async () => {
    const { scoped, create } = buildScoped()

    await withTenant("42", () =>
      scoped.create({ model: "session", data: { token: "t" } }),
    )

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ model: "session", data: { token: "t" } }),
    )
    const call = create.mock.calls[0]?.[0] as AdapterCall
    expect(call.data).not.toHaveProperty("tenantId")
  })

  test("scopes account identity lookups (accountId) to the bound tenant", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValue(null)

    await withTenant("42", () =>
      scoped.findOne({
        model: "account",
        where: [
          { field: "accountId", value: "g-1" },
          { field: "providerId", value: "google" },
        ],
      }),
    )

    const passed = findOne.mock.calls[0]?.[0] as AdapterCall
    expect(passed.where).toContainEqual({ field: "tenantId", value: "42" })
  })

  test("leaves credential lookups by userId tenant-neutral", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValue(null)

    await withTenant("42", () =>
      scoped.findOne({
        model: "account",
        where: [
          { field: "userId", value: "7" },
          { field: "providerId", value: "credential" },
          { field: "accountId", value: "7" },
        ],
      }),
    )

    const passed = findOne.mock.calls[0]?.[0] as AdapterCall
    expect(passed.where).not.toContainEqual({ field: "tenantId", value: "42" })
  })

  test("leaves account lookups by userId tenant-neutral", async () => {
    const { scoped, findMany } = buildScoped()

    await withTenant("42", () =>
      scoped.findMany({
        model: "account",
        where: [{ field: "userId", value: "7" }],
      }),
    )

    const passed = findMany.mock.calls[0]?.[0] as AdapterCall
    expect(passed.where?.some((c) => c.field === "tenantId")).toBe(false)
  })

  test("scopes user lookups by email to the bound tenant", async () => {
    const { scoped, findMany, count } = buildScoped()

    await withTenant("42", async () => {
      await scoped.findMany({
        model: "user",
        where: [{ field: "email", value: "a@b.com" }],
      })
      await scoped.count({
        model: "user",
        where: [{ field: "email", value: "a@b.com" }],
      })
    })

    for (const fn of [findMany, count]) {
      const passed = fn.mock.calls[0]?.[0] as AdapterCall
      expect(passed.where).toContainEqual({ field: "tenantId", value: "42" })
    }
  })

  test("leaves non-email user lookups (by id/token) tenant-neutral", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValue({ id: "7" })

    await withTenant("42", () =>
      scoped.findOne({ model: "user", where: [{ field: "id", value: "7" }] }),
    )

    const passed = findOne.mock.calls[0]?.[0] as AdapterCall
    expect(passed.where).toEqual([{ field: "id", value: "7" }])
  })

  test("falls back to the tenant owner when the scoped email lookup misses", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "200" })
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })

    const result = await withTenant("400", () =>
      scoped.findOne({
        model: "user",
        where: [{ field: "email", value: "owner@b.com" }],
      }),
    )

    expect(result).toEqual({ id: "200" })
    const secondWhere = (findOne.mock.calls[1]?.[0] as AdapterCall).where
    expect(secondWhere).toContainEqual({ field: "id", value: "200" })
    // The fallback resolves only the owner's ROOT-tenant account.
    expect(secondWhere).toContainEqual({ field: "tenantId", value: ROOT })
  })

  test("owner fallback misses when the owner row is not in the root tenant", async () => {
    const { scoped, findOne } = buildScoped()
    // Scoped lookup misses; the root-constrained owner retry misses too (the
    // owner row is parked in some non-root tenant — data drift).
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })

    const result = await withTenant("400", () =>
      scoped.findOne({
        model: "user",
        where: [{ field: "email", value: "owner@b.com" }],
      }),
    )

    expect(result).toBeNull()
    const secondWhere = (findOne.mock.calls[1]?.[0] as AdapterCall).where
    expect(secondWhere).toContainEqual({ field: "tenantId", value: ROOT })
  })

  test("applies the owner fallback on the OAuth social path too", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "200" })
    tenantFindById.mockResolvedValueOnce({ ownerId: "200" })

    const result = await withTenant("400", () =>
      scoped.findOne({
        model: "user",
        where: [{ field: "email", value: "owner@b.com" }],
      }),
    )

    // A social sign-in with the owner's email resolves the owner's existing
    // root-tenant account instead of creating a tenant-scoped duplicate.
    expect(result).toEqual({ id: "200" })
    const secondWhere = (findOne.mock.calls[1]?.[0] as AdapterCall).where
    expect(secondWhere).toContainEqual({ field: "id", value: "200" })
    expect(secondWhere).toContainEqual({ field: "tenantId", value: ROOT })
  })

  test("does not fall back on the root tenant (no owner)", async () => {
    const { scoped, findOne } = buildScoped()
    findOne.mockResolvedValueOnce(null)

    const result = await scoped.findOne({
      model: "user",
      where: [{ field: "email", value: "ghost@b.com" }],
    })

    expect(result).toBeNull()
    // Only the scoped lookup ran; no owner fallback for the root tenant.
    expect(findOne).toHaveBeenCalledTimes(1)
    expect(tenantFindById).not.toHaveBeenCalled()
  })
})
