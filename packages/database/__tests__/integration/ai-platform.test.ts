// @vitest-environment node

/**
 * AI Platform storage against a real, migrated database: the one-active-key
 * rule, AI credit arithmetic under concurrency, the Daily rollup and the
 * database defaults/CHECKs. Rows are committed (concurrent sessions must see
 * them), so every case removes what it created. Skipped unless `DATABASE_URL`
 * points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db:parallel ai-platform`.
 */

import { afterAll, describe, expect, test } from "vitest"
import { db, eq, inArray, sql } from "../../src/client"
import type { CredentialEncrypted } from "../../src/partials/credential"
import { platformAiCatalogEntryRepository } from "../../src/repositories/platform-ai-catalog-entry"
import { platformAiCredentialRepository } from "../../src/repositories/platform-ai-credential"
import {
  type PlatformAiUsageDailyIncrement,
  platformAiUsageRepository,
} from "../../src/repositories/platform-ai-usage"
import { tenantRepository } from "../../src/repositories/tenant"
import { userRepository } from "../../src/repositories/user"
import { userQuotaRepository } from "../../src/repositories/user-quota"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const secret: CredentialEncrypted = { v: 1, iv: "iv", text: "text", tag: "tag" }
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const createdUserIds: string[] = []
const createdTenantIds: string[] = []
// Daily rows have no FK; a tenant id no real row uses keeps them apart.
const dailyTenantId = String(
  9_000_000_000_000 + Math.floor(Math.random() * 1e9),
)

const createUser = async (name: string, tenantId?: string) => {
  const [user] = await db
    .insert(schema.userModel)
    .values({ email: `ai-platform-${name}-${suffix}@example.test`, tenantId })
    .returning({ id: schema.userModel.id, email: schema.userModel.email })
  createdUserIds.push(user.id)
  return user
}

const createQuota = async (
  userId: string,
  amounts: { limit: string; used: string },
) => {
  await db.insert(schema.userQuotaModel).values({
    userId,
    aiCreditLimit: sql`${amounts.limit}::numeric`,
    aiCreditUsed: sql`${amounts.used}::numeric`,
  })
}

const input = (model: string) => ({
  provider: "openai" as const,
  model,
  name: `Name ${model}`,
  providerModel: model,
  capabilities: ["chat" as const],
  suggestedDefaultFor: [],
  retiresAt: null,
})

describe.skipIf(!databaseUrl)("AI Platform storage", () => {
  afterAll(async () => {
    await db
      .delete(schema.platformAiUsageDailyModel)
      .where(eq(schema.platformAiUsageDailyModel.tenantId, dailyTenantId))
    if (createdTenantIds.length > 0) {
      // Users of the test tenants go first (the tenant FK is RESTRICT); the
      // tenant owners live in the root tenant and are deleted below.
      await db
        .delete(schema.userModel)
        .where(inArray(schema.userModel.tenantId, createdTenantIds))
      await db
        .delete(schema.tenantModel)
        .where(inArray(schema.tenantModel.id, createdTenantIds))
    }
    if (createdUserIds.length > 0) {
      // PlatformAiProvider, PlatformAiModel and UserQuota cascade with the user.
      await db
        .delete(schema.userModel)
        .where(inArray(schema.userModel.id, createdUserIds))
    }
  })

  describe("PlatformAiModel", () => {
    test("a new owner lists nothing; entries are added after startPosition in order", async () => {
      const reseller = await createUser("entry-add")
      expect(
        await platformAiCatalogEntryRepository.listByOwner(reseller.id),
      ).toEqual([])
      await platformAiCatalogEntryRepository.insertMany({
        userId: reseller.id,
        entries: [input("a"), input("b")],
        startPosition: 3,
      })
      const listed = await platformAiCatalogEntryRepository.listByOwner(
        reseller.id,
      )
      expect(listed.map((row) => [row.modelKey, row.position])).toEqual([
        ["a", 3],
        ["b", 4],
      ])
    })

    test("adding a model the owner lists keeps it; owners and providers are independent", async () => {
      const first = await createUser("entry-owner-a")
      const second = await createUser("entry-owner-b")
      for (const userId of [first.id, second.id]) {
        await platformAiCatalogEntryRepository.insertMany({
          userId,
          entries: [input("same")],
          startPosition: 0,
        })
      }
      await platformAiCatalogEntryRepository.updateIdentity({
        userId: first.id,
        provider: "openai",
        model: "same",
        name: "Renamed",
        providerModel: "renamed-key",
      })
      const added = await platformAiCatalogEntryRepository.insertMany({
        userId: first.id,
        entries: [input("same")],
        startPosition: 9,
      })
      expect(added).toEqual([])
      const [kept] = await platformAiCatalogEntryRepository.listByOwner(
        first.id,
      )
      expect(kept).toMatchObject({
        name: "Renamed",
        providerModelId: "renamed-key",
        position: 0,
      })
      const [other] = await platformAiCatalogEntryRepository.listByOwner(
        second.id,
      )
      expect(other?.name).toBe("Name same")
    })

    test("a soft-deleted model is hidden, and adding it again restores the row", async () => {
      const reseller = await createUser("entry-delete")
      const [created] = await platformAiCatalogEntryRepository.insertMany({
        userId: reseller.id,
        entries: [input("gone"), input("stays")],
        startPosition: 0,
      })
      const deleted = await platformAiCatalogEntryRepository.softDelete({
        userId: reseller.id,
        provider: "openai",
        models: ["gone"],
      })
      expect(deleted).toEqual(["gone"])
      expect(
        (await platformAiCatalogEntryRepository.listByOwner(reseller.id)).map(
          (row) => row.modelKey,
        ),
      ).toEqual(["stays"])

      const restored = await platformAiCatalogEntryRepository.insertMany({
        userId: reseller.id,
        entries: [{ ...input("gone"), name: "Back" }],
        startPosition: 5,
      })
      expect(restored[0]).toMatchObject({
        id: created?.id,
        name: "Back",
        position: 5,
        deletedAt: null,
      })
    })

    test("setPositions renumbers the listed models", async () => {
      const reseller = await createUser("entry-order")
      await platformAiCatalogEntryRepository.insertMany({
        userId: reseller.id,
        entries: [input("a"), input("b"), input("c")],
        startPosition: 0,
      })
      await platformAiCatalogEntryRepository.setPositions({
        userId: reseller.id,
        provider: "openai",
        positions: { c: 0, a: 1, b: 2 },
      })
      expect(
        (
          await platformAiCatalogEntryRepository.listByOwnerProvider({
            userId: reseller.id,
            provider: "openai",
          })
        ).map((row) => row.modelKey),
      ).toEqual(["c", "a", "b"])
    })

    test("first-enable eligibility stays consumed after a soft delete and restoration", async () => {
      const owner = await createUser("entry-first-enable")
      const entries = [
        { ...input("candidate"), suggestedDefaultFor: ["chat" as const] },
      ]
      await platformAiCatalogEntryRepository.insertMany({
        userId: owner.id,
        entries,
        startPosition: 0,
      })
      await db.transaction(async (tx) => {
        await platformAiCatalogEntryRepository.lockOwner(owner.id, tx)
        await platformAiCatalogEntryRepository.consumeSuggestedDefaults(
          { userId: owner.id, provider: "openai", models: ["candidate"] },
          tx,
        )
      })
      await platformAiCatalogEntryRepository.softDelete({
        userId: owner.id,
        provider: "openai",
        models: ["candidate"],
      })
      await platformAiCatalogEntryRepository.insertMany({
        userId: owner.id,
        entries,
        startPosition: 0,
      })
      const [restored] = await platformAiCatalogEntryRepository.listByOwner(
        owner.id,
      )
      expect(restored?.suggestedDefaultFor).toEqual([])
    })

    test("the ChatbotX owner (NULL) has its own list, and a model id is unique per owner", async () => {
      const id = `platform-only-${suffix}`
      await platformAiCatalogEntryRepository.insertMany({
        userId: null,
        entries: [input(id)],
        startPosition: 0,
      })
      const again = await platformAiCatalogEntryRepository.insertMany({
        userId: null,
        entries: [input(id)],
        startPosition: 1,
      })
      expect(again).toEqual([])
      const rows = (
        await platformAiCatalogEntryRepository.listByOwner(null)
      ).filter((row) => row.modelKey === id)
      expect(rows).toHaveLength(1)
      await db
        .delete(schema.platformAiModel)
        .where(eq(schema.platformAiModel.modelKey, id))
    })
  })

  describe("PlatformAiProvider", () => {
    test("one key per (owner, provider); upsert keeps models and isActive", async () => {
      const reseller = await createUser("cred-upsert")
      const first = await platformAiCredentialRepository.upsertKey({
        userId: reseller.id,
        provider: "openai",
        secret,
      })
      expect(first.isActive).toBe(false)
      await platformAiCatalogEntryRepository.insertMany({
        userId: reseller.id,
        startPosition: 0,
        entries: [input("gpt-5.4-mini")],
      })

      const models = [
        {
          model: "gpt-5.4-mini",
          pricing: {
            type: "token" as const,
            inputMicroUsdPer1M: 150_000,
            outputMicroUsdPer1M: 600_000,
          },
        },
      ]
      await platformAiCredentialRepository.saveModels({
        userId: reseller.id,
        provider: "openai",
        models,
        disabledModels: [],
        defaultModels: {},
      })
      await platformAiCredentialRepository.setActive({
        userId: reseller.id,
        provider: "openai",
      })

      const replaced = await platformAiCredentialRepository.upsertKey({
        userId: reseller.id,
        provider: "openai",
        secret: { ...secret, text: "rotated" },
      })
      expect(replaced.id).toBe(first.id)
      expect(replaced.secret?.text).toBe("rotated")
      expect(
        (await platformAiCredentialRepository.findActiveByOwner(reseller.id))
          ?.models,
      ).toEqual(models)
      expect(replaced.isActive).toBe(true)
    })

    test("root and two resellers price the same model independently before adding a key", async () => {
      const a = await createUser("price-a")
      const b = await createUser("price-b")
      const provider = "openai"
      const model = `shared-${suffix}`
      const owners = [null, a.id, b.id]
      const price = (index: number) => ({
        model,
        pricing: { type: "perCall" as const, microUsdPerCall: index + 1 },
      })
      // Roll back even successful assertions to preserve any root configuration.
      const rollback = new Error("rollback test configuration")
      await expect(
        db.transaction(async (tx) => {
          for (const [index, userId] of owners.entries()) {
            await platformAiCatalogEntryRepository.insertMany(
              {
                userId,
                entries: [input(model)],
                startPosition: 0,
              },
              tx,
            )
            await platformAiCredentialRepository.saveModels(
              {
                provider,
                userId,
                models: index === 1 ? [] : [price(index)],
                disabledModels: index === 1 ? [price(index)] : [],
                defaultModels: {},
              },
              tx,
            )
          }
          for (const [index, userId] of owners.entries()) {
            const result =
              await platformAiCredentialRepository.findByOwnerProvider(
                { userId, provider },
                tx,
              )
            expect(result?.models).toEqual(index === 1 ? [] : [price(index)])
            expect(result?.disabledModels).toEqual(
              index === 1 ? [price(index)] : [],
            )
          }
          await platformAiCatalogEntryRepository.softDelete(
            { userId: a.id, provider, models: [model] },
            tx,
          )
          const restored = await platformAiCatalogEntryRepository.insertMany(
            {
              userId: a.id,
              entries: [input(model)],
              startPosition: 0,
            },
            tx,
          )
          expect(restored[0]).toMatchObject({ isEnabled: false, pricing: null })
          await platformAiCredentialRepository.upsertKey(
            { userId: b.id, provider, secret },
            tx,
          )
          await platformAiCredentialRepository.remove(
            {
              userId: b.id,
              provider,
              expectedActive: false,
              expectedSecret: secret,
            },
            tx,
          )
          expect(
            (await platformAiCatalogEntryRepository.listByOwner(b.id, tx))[0],
          ).toMatchObject({ isEnabled: true, pricing: price(2).pricing })
          expect(
            (
              await platformAiCredentialRepository.findByOwnerProvider(
                { userId: null, provider },
                tx,
              )
            )?.models,
          ).toEqual([price(0)])
          throw rollback
        }),
      ).rejects.toBe(rollback)
    })

    test("at most one active row per owner, and owners are independent", async () => {
      const reseller = await createUser("cred-active")
      for (const provider of ["openai", "claude"] as const) {
        await platformAiCredentialRepository.upsertKey({
          userId: reseller.id,
          provider,
          secret,
        })
      }

      await platformAiCredentialRepository.setActive({
        userId: reseller.id,
        provider: "openai",
      })
      // Concurrent switches queue on the row lock; neither breaks the index.
      await Promise.all([
        platformAiCredentialRepository.setActive({
          userId: reseller.id,
          provider: "claude",
        }),
        platformAiCredentialRepository.setActive({
          userId: reseller.id,
          provider: "openai",
        }),
      ])
      const rows = await platformAiCredentialRepository.listByOwner(reseller.id)
      expect(rows.filter((row) => row.isActive)).toHaveLength(1)

      // The partial unique index itself refuses a second active row.
      const inactive = rows.find((row) => !row.isActive)
      await expect(
        db
          .update(schema.platformAiProviderModel)
          .set({ isActive: true })
          .where(eq(schema.platformAiProviderModel.id, inactive?.id ?? "0")),
      ).rejects.toThrow()

      // Another owner's active row is unaffected.
      const other = await createUser("cred-other")
      await platformAiCredentialRepository.upsertKey({
        userId: other.id,
        provider: "gemini",
        secret,
      })
      await platformAiCredentialRepository.setActive({
        userId: other.id,
        provider: "gemini",
      })
      const active = await platformAiCredentialRepository.findActiveByOwner(
        reseller.id,
      )
      expect(active?.userId).toBe(reseller.id)
      expect(
        (await platformAiCredentialRepository.findActiveByOwner(other.id))
          ?.provider,
      ).toBe("gemini")

      // No key for the provider → nothing changes.
      await expect(
        platformAiCredentialRepository.setActive({
          userId: reseller.id,
          provider: "deepseek",
        }),
      ).resolves.toBeUndefined()
      expect(
        (await platformAiCredentialRepository.findActiveByOwner(reseller.id))
          ?.id,
      ).toBe(active?.id)
    })

    test("rejects a provider outside the CHECK", async () => {
      const reseller = await createUser("cred-check")
      await expect(
        db.insert(schema.platformAiProviderModel).values({
          userId: reseller.id,
          provider: "muse" as never,
          secret,
        }),
      ).rejects.toThrow()
    })

    test("remove clears the key and retains configuration", async () => {
      const reseller = await createUser("cred-remove")
      await platformAiCredentialRepository.upsertKey({
        userId: reseller.id,
        provider: "deepseek",
        secret,
      })
      const removed = await platformAiCredentialRepository.remove({
        expectedActive: false,
        expectedSecret: secret,
        userId: reseller.id,
        provider: "deepseek",
      })
      expect(removed?.provider).toBe("deepseek")
      await expect(
        platformAiCredentialRepository.findByOwnerProvider({
          userId: reseller.id,
          provider: "deepseek",
        }),
      ).resolves.toMatchObject({ secret: null, isActive: false })
    })
  })

  describe("UserQuota AI credits", () => {
    test("concurrent increments add up exactly and never touch the limit", async () => {
      const owner = await createUser("credit-concurrent")
      await createQuota(owner.id, { limit: "10000", used: "0" })

      await Promise.all(
        Array.from({ length: 20 }, () =>
          userQuotaRepository.incrementAiCreditUsed(owner.id, "0.123"),
        ),
      )

      await expect(
        userQuotaRepository.getAiCredits(owner.id),
      ).resolves.toMatchObject({
        limit: "10000.000000",
        used: "2.460000",
        remaining: "9997.540000",
      })
    })

    test("remaining is exact numeric, and negative once used passes the limit", async () => {
      const owner = await createUser("credit-remaining")
      await createQuota(owner.id, {
        limit: "10000.000001",
        used: "2345.678002",
      })
      expect(
        (await userQuotaRepository.getAiCredits(owner.id))?.remaining,
      ).toBe("7654.321999")

      const after = await userQuotaRepository.incrementAiCreditUsed(
        owner.id,
        "7655.000",
      )
      expect(after).toMatchObject({
        limit: "10000.000001",
        used: "10000.678002",
        remaining: "-0.678001",
      })
    })

    test("a user without a UserQuota row gets undefined and no row", async () => {
      const user = await createUser("credit-none")
      await expect(
        userQuotaRepository.getAiCredits(user.id),
      ).resolves.toBeUndefined()
      await expect(
        userQuotaRepository.incrementAiCreditUsed(user.id, "1.000"),
      ).resolves.toBeUndefined()
      const rows = await db
        .select({ id: schema.userQuotaModel.id })
        .from(schema.userQuotaModel)
        .where(eq(schema.userQuotaModel.userId, user.id))
      expect(rows).toEqual([])
    })

    test("refuses a malformed amount", async () => {
      await expect(
        userQuotaRepository.incrementAiCreditUsed("1", "1.2345"),
      ).rejects.toThrow()
      await expect(
        userQuotaRepository.incrementAiCreditUsed("1", "-1"),
      ).rejects.toThrow()
    })

    test("the same email in two tenants resolves to each tenant's user", async () => {
      const resellerOwner = await createUser("tenant-owner")
      const [tenant] = await db
        .insert(schema.tenantModel)
        .values({ ownerId: resellerOwner.id })
        .returning({ id: schema.tenantModel.id })
      createdTenantIds.push(tenant.id)

      const email = `ai-platform-same-${suffix}@example.test`
      const [rootUser] = await db
        .insert(schema.userModel)
        .values({ email, tenantId: "1" })
        .returning({ id: schema.userModel.id })
      const [resellerUser] = await db
        .insert(schema.userModel)
        .values({ email, tenantId: tenant.id })
        .returning({ id: schema.userModel.id })
      createdUserIds.push(rootUser.id, resellerUser.id)

      await expect(
        userRepository.findIdByEmail({ email, tenantId: "1" }),
      ).resolves.toEqual({ id: rootUser.id })
      await expect(
        userRepository.findIdByEmail({ email, tenantId: tenant.id }),
      ).resolves.toEqual({ id: resellerUser.id })
    })
  })

  describe("PlatformAiUsageDaily", () => {
    const row = (
      overrides: Partial<PlatformAiUsageDailyIncrement>,
    ): PlatformAiUsageDailyIncrement => ({
      day: "2026-12-01",
      tenantId: dailyTenantId,
      ownerId: "11",
      workspaceId: "21",
      provider: "openai",
      model: "gpt-5.4-mini",
      calls: 1,
      inputTokens: 100,
      outputTokens: 50,
      audioDurationMs: 1250,
      costMicroUsd: 45,
      creditsCharged: "0.059",
      ...overrides,
    })

    test("addDaily adds into the row of the same key", async () => {
      await Promise.all(
        Array.from({ length: 5 }, () =>
          platformAiUsageRepository.addDaily(row({})),
        ),
      )
      const { rows } = await platformAiUsageRepository.listForTenant({
        tenantId: dailyTenantId,
        from: "2026-12-01",
        to: "2026-12-01",
        limit: 10,
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        calls: 5,
        inputTokens: 500,
        outputTokens: 250,
        audioDurationMs: 6250,
        costMicroUsd: 225,
        creditsCharged: "0.295",
      })
    })

    test("listForTenant pages without skipping or repeating a row", async () => {
      const keys: PlatformAiUsageDailyIncrement[] = []
      for (const day of ["2026-11-01", "2026-11-02", "2026-11-03"]) {
        for (const workspaceId of ["31", "32"]) {
          for (const model of ["a", "b"]) {
            keys.push(row({ day, workspaceId, model }))
          }
        }
      }
      for (const key of keys) {
        await platformAiUsageRepository.addDaily(key)
      }

      const seen: string[] = []
      let cursor: Parameters<
        typeof platformAiUsageRepository.listForTenant
      >[0]["cursor"]
      for (let page = 0; page < 10; page++) {
        const result = await platformAiUsageRepository.listForTenant({
          tenantId: dailyTenantId,
          from: "2026-11-01",
          to: "2026-11-30",
          cursor,
          limit: 5,
        })
        seen.push(
          ...result.rows.map((r) => `${r.day}|${r.workspaceId}|${r.model}`),
        )
        cursor = result.nextCursor
        if (!cursor) {
          break
        }
      }
      expect(seen).toHaveLength(keys.length)
      expect(new Set(seen).size).toBe(keys.length)
      expect(seen[0]?.startsWith("2026-11-03")).toBe(true)

      const filtered = await platformAiUsageRepository.listForTenant({
        tenantId: dailyTenantId,
        from: "2026-11-01",
        to: "2026-11-30",
        workspaceId: "31",
        model: "a",
        limit: 50,
      })
      expect(filtered.rows).toHaveLength(3)
      expect(filtered.nextCursor).toBeUndefined()
    })

    test("summarizeForTenant and the provider filter stay inside the filter", async () => {
      const rows = [
        row({ day: "2026-10-01", provider: "openai", model: "a" }),
        row({ day: "2026-10-02", provider: "openai", model: "b" }),
        row({
          day: "2026-10-02",
          provider: "gemini",
          model: "c",
          costMicroUsd: 1000,
          creditsCharged: "1.300",
        }),
        // Another tenant on the same days must never be counted.
        row({ day: "2026-10-02", tenantId: `${dailyTenantId}1` }),
      ]
      for (const entry of rows) {
        await platformAiUsageRepository.addDaily(entry)
      }
      const range = {
        tenantId: dailyTenantId,
        from: "2026-10-01",
        to: "2026-10-31",
      }
      try {
        await expect(
          platformAiUsageRepository.summarizeForTenant(range),
        ).resolves.toEqual({
          calls: 3,
          inputTokens: 300,
          outputTokens: 150,
          audioDurationMs: 3750,
          costMicroUsd: 1090,
          creditsCharged: "1.418",
        })
        await expect(
          platformAiUsageRepository.summarizeForTenant({
            ...range,
            provider: "openai",
          }),
        ).resolves.toMatchObject({ calls: 2, creditsCharged: "0.118" })

        const listed = await platformAiUsageRepository.listForTenant({
          ...range,
          provider: "gemini",
          limit: 50,
        })
        expect(listed.rows.map((r) => r.model)).toEqual(["c"])

        await expect(
          platformAiUsageRepository.summarizeForTenant({
            ...range,
            model: "nope",
          }),
        ).resolves.toEqual({
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          audioDurationMs: 0,
          costMicroUsd: 0,
          creditsCharged: "0.000",
        })
      } finally {
        await db
          .delete(schema.platformAiUsageDailyModel)
          .where(
            eq(schema.platformAiUsageDailyModel.tenantId, `${dailyTenantId}1`),
          )
      }
    })

    test("deleteBefore stops at maxBatches and keeps rows on or after the cutoff", async () => {
      for (let i = 0; i < 7; i++) {
        await platformAiUsageRepository.addDaily(
          row({ day: "2020-01-01", workspaceId: String(100 + i) }),
        )
      }
      await platformAiUsageRepository.addDaily(
        row({ day: "2020-01-02", workspaceId: "200" }),
      )

      const countOld = async () => {
        const result = await platformAiUsageRepository.listForTenant({
          tenantId: dailyTenantId,
          from: "2020-01-01",
          to: "2020-01-01",
          limit: 500,
        })
        return result.rows.length
      }

      const partial = await platformAiUsageRepository.deleteBefore({
        beforeDay: "2020-01-02",
        batchSize: 2,
        maxBatches: 2,
      })
      expect(partial).toEqual({ deleted: 4, batches: 2, done: false })
      expect(await countOld()).toBe(3)

      const rest = await platformAiUsageRepository.deleteBefore({
        beforeDay: "2020-01-02",
        batchSize: 2,
        maxBatches: 10,
      })
      expect(rest.done).toBe(true)
      expect(await countOld()).toBe(0)

      const kept = await platformAiUsageRepository.listForTenant({
        tenantId: dailyTenantId,
        from: "2020-01-02",
        to: "2020-01-02",
        limit: 10,
      })
      expect(kept.rows).toHaveLength(1)
    })
  })

  describe("database defaults and CHECKs", () => {
    test("AI Platform and AI Auto Reply default to false, backup credit to true", async () => {
      const owner = await createUser("ws-default")
      const [workspace] = await db
        .insert(schema.workspaceModel)
        .values({ name: `ai-platform-${suffix}`, ownerId: owner.id })
        .returning({
          id: schema.workspaceModel.id,
          aiPlatformEnabled: schema.workspaceModel.aiPlatformEnabled,
          aiPlatformAutoReply: schema.workspaceModel.aiPlatformAutoReply,
          aiPlatformFallback: schema.workspaceModel.aiPlatformFallback,
        })
      try {
        expect(workspace.aiPlatformEnabled).toBe(false)
        expect(workspace.aiPlatformAutoReply).toBe(false)
        expect(workspace.aiPlatformFallback).toBe(true)
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspace.id))
      }
    })

    test("AIFile.embeddingModelKey starts NULL (embedded before the key: never outdated)", async () => {
      const owner = await createUser("ai-file-key")
      const [workspace] = await db
        .insert(schema.workspaceModel)
        .values({ name: `ai-platform-file-${suffix}`, ownerId: owner.id })
        .returning({ id: schema.workspaceModel.id })
      try {
        const [file] = await db
          .insert(schema.aiFileModel)
          .values({
            name: "faq.txt",
            path: `ai-platform-${suffix}/faq.txt`,
            size: 1,
            mimeType: "text/plain",
            workspaceId: workspace.id,
          })
          .returning({
            id: schema.aiFileModel.id,
            embeddingModelKey: schema.aiFileModel.embeddingModelKey,
          })
        expect(file.embeddingModelKey).toBeNull()
        await db
          .delete(schema.aiFileModel)
          .where(eq(schema.aiFileModel.id, file.id))
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspace.id))
      }
    })

    test("Tenant.aiCreditMarkupBps defaults to 3000 and the CHECK bounds it", async () => {
      const resellerOwner = await createUser("tenant-markup")
      // Raw insert: the database default, not drizzle's, must fill the column.
      const inserted = await db.execute<{
        id: string
        aiCreditMarkupBps: number
      }>(
        sql`INSERT INTO "Tenant" ("id", "ownerId") VALUES (${String(
          8_000_000_000_000 + Math.floor(Math.random() * 1e9),
        )}, ${resellerOwner.id}) RETURNING "id"::text AS id, "aiCreditMarkupBps"`,
      )
      const tenant = inserted.rows[0]
      createdTenantIds.push(tenant.id)
      expect(tenant.aiCreditMarkupBps).toBe(3000)

      await expect(
        tenantRepository.setTenantAiCreditMarkup({
          tenantId: tenant.id,
          aiCreditMarkupBps: 100_000,
        }),
      ).resolves.toEqual({
        id: tenant.id,
        ownerId: resellerOwner.id,
        aiCreditMarkupBps: 100_000,
      })
      await expect(
        tenantRepository.setTenantAiCreditMarkup({
          tenantId: tenant.id,
          aiCreditMarkupBps: 100_001,
        }),
      ).rejects.toThrow()
      await expect(
        tenantRepository.setTenantAiCreditMarkup({
          tenantId: tenant.id,
          aiCreditMarkupBps: -1,
        }),
      ).rejects.toThrow()
    })
  })
})
