// @vitest-environment node

/**
 * `userService.requestAnonymousAccountDeletion` against an account that changes
 * after the cleanup script listed it. Commits for real, so each test deletes
 * its rows afterwards. Skipped unless `DATABASE_URL` is a reachable database;
 * run with `pnpm --filter @chatbotx.io/business test:db`.
 */
import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  tenantModel,
  userModel,
  userQuotaModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"
import { barrier, heldBy, within } from "../helpers/template-concurrency"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

const { accountApiTokenService } = await import(
  "../../src/account-api-token/service"
)
const { AnonymousAccountKeptError } = await import(
  "../../src/user/anonymous-account"
)
const { userService } = await import("../../src/user/service")

const hasDatabase = (() => {
  const url = process.env.DATABASE_URL
  return Boolean(url && URL.canParse(url) && new URL(url).port !== "1")
})()

describe.skipIf(!hasDatabase)("requestAnonymousAccountDeletion", () => {
  const userIds: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const userId of userIds.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.ownerId, userId))
      await db.delete(tenantModel).where(eq(tenantModel.ownerId, userId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const seedUser = async (isAnonymous = true) => {
    const id = createId()
    await db
      .insert(userModel)
      .values({ id, email: `anon-race-${id}@example.test`, isAnonymous })
    userIds.push(id)
    return id
  }

  const deletionRequestedAt = async (userId: string) =>
    (await userService.findById(userId))?.deletionRequestedAt

  const request = (userId: string, includeUsed = false) =>
    userService.requestAnonymousAccountDeletion({ userId, includeUsed })

  const waitForBlockedSession = async () => {
    await vi.waitFor(
      async () => {
        const { rows } = await db.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%for update%' and query like '%"User"%'`,
        )
        expect(rows.length).toBeGreaterThan(0)
      },
      { timeout: 8000, interval: 25 },
    )
  }

  test("requests the deletion of an empty account", async () => {
    vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
    const userId = await seedUser()

    await request(userId)

    expect(await deletionRequestedAt(userId)).toBeInstanceOf(Date)
    // A second request finds it awaiting deletion already.
    await expect(request(userId)).rejects.toMatchObject({ use: undefined })
  })

  test("requests the deletion of the one listed account that only has a quota row", async () => {
    vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
    const otherUserId = await seedUser()
    const userId = await seedUser()
    await db.insert(userQuotaModel).values({ userId })

    await expect(
      userService.listAnonymousAccounts({
        afterUserId: null,
        limit: 100,
        userId,
      }),
    ).resolves.toEqual([
      expect.objectContaining({ id: userId, hasQuota: true }),
    ])
    await request(userId)

    expect(await deletionRequestedAt(userId)).toBeInstanceOf(Date)
    expect(await deletionRequestedAt(otherUserId)).toBeNull()
  })

  test("waits for a workspace being created and then keeps the account", async () => {
    const userId = await seedUser()
    const inserted = barrier()
    const commit = barrier()
    const creating = db.transaction(async (tx) => {
      await tx
        .insert(workspaceModel)
        .values({ name: "anon race", ownerId: userId })
      inserted.open()
      await commit.promise
    })
    await heldBy(inserted.promise, creating)

    const deleting = request(userId).catch((error: unknown) => error)
    try {
      await waitForBlockedSession()
    } finally {
      commit.open()
      await creating
    }

    const error = await within(deleting)
    expect(error).toBeInstanceOf(AnonymousAccountKeptError)
    expect(error).toMatchObject({ use: "used" })
    expect(await deletionRequestedAt(userId)).toBeNull()
  })

  test.each([
    false,
    true,
  ])("never touches a tenant owner (includeUsed: %s)", async (includeUsed) => {
    const userId = await seedUser()
    await db.insert(tenantModel).values({ ownerId: userId })

    await expect(request(userId, includeUsed)).rejects.toMatchObject({
      use: "tenantOwner",
    })

    expect(await deletionRequestedAt(userId)).toBeNull()
    const [tenant] = await db
      .select({ status: tenantModel.status })
      .from(tenantModel)
      .where(eq(tenantModel.ownerId, userId))
    expect(tenant?.status).toBe("active")
  })

  test("refuses a user who is not anonymous", async () => {
    const userId = await seedUser(false)

    await expect(request(userId, true)).rejects.toBeInstanceOf(
      AnonymousAccountKeptError,
    )
    expect(await deletionRequestedAt(userId)).toBeNull()
  })

  test("removes a used account with includeUsed", async () => {
    vi.spyOn(accountApiTokenService, "invalidateForUser").mockResolvedValue()
    const userId = await seedUser()
    const { workspaceService } = await import("../../src/workspace/service")
    vi.spyOn(workspaceService, "finalizeScheduledDeletion").mockResolvedValue()
    await db
      .insert(workspaceModel)
      .values({ name: "anon race", ownerId: userId })

    await request(userId, true)

    expect(await deletionRequestedAt(userId)).toBeInstanceOf(Date)
  })
})
