// @vitest-environment node

/**
 * The list of posts that wait for a person, against a real Postgres: soonest
 * slot first, keyset pages that share no row (rows with the same slot
 * included), `pending` apart from `expired`, other workspaces and decided
 * posts left out. Slots are relative to now. Commits for real, so every test
 * deletes its workspace.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { socialPostRecurrenceRepository } from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  publishDestinationModel,
  socialPostModel,
  socialPostRecurrenceOccurrenceModel,
  socialPostTargetModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, describe, expect, test, vi } from "vitest"

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/platform/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/platform/settings")>()),
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))

const findStudioProductFacts = vi.fn()
vi.mock("../../src/social-post-ai/studio-product", () => ({
  findStudioProduct: vi.fn(),
  findStudioProductFacts,
}))

const { socialPostApprovalService } = await import(
  "../../src/social-post/approval.service"
)
const { socialPostService } = await import("../../src/social-post/service")
const { aiSeriesService } = await import(
  "../../src/social-post/ai-series.service"
)

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 3_600_000

type Fixture = { destinationId: string; userId: string; workspaceId: string }
type State = "pending" | "expired" | "rejected" | "approved"

describe.skipIf(!databaseUrl)("the posts waiting for approval", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `awaiting-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `awaiting-${suffix}`, ownerId: user.id })
      .returning({ id: workspaceModel.id })
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        channel: "messenger",
        name: "page",
        sourceId: `page-${suffix}`,
        workspaceId: workspace.id,
      })
      .returning({ id: inboxModel.id })
    const [destination] = await db
      .insert(publishDestinationModel)
      .values({
        inboxId: inbox.id,
        provider: "facebook",
        workspaceId: workspace.id,
      })
      .returning({ id: publishDestinationModel.id })
    const fixture = {
      destinationId: destination.id,
      userId: user.id,
      workspaceId: workspace.id,
    }
    created.push(fixture)
    return fixture
  }

  afterEach(async () => {
    findStudioProductFacts.mockReset()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db
        .delete(socialPostRecurrenceOccurrenceModel)
        .where(eq(socialPostRecurrenceOccurrenceModel.workspaceId, workspaceId))
      await db
        .delete(socialPostTargetModel)
        .where(eq(socialPostTargetModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const post = async (
    fixture: Fixture,
    state: State,
    slot: Date,
    text: string,
  ) => {
    const made = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text,
      workspaceId: fixture.workspaceId,
    })
    await db
      .update(socialPostModel)
      .set({ approvalSlotAt: slot, approvalState: state })
      .where(eq(socialPostModel.id, made.id))
    return made.id
  }

  test("lists pending posts soonest first, and expired ones apart", async () => {
    const fixture = await makeFixture()
    const now = Date.now()
    const later = await post(
      fixture,
      "pending",
      new Date(now + 5 * HOUR_MS),
      "later",
    )
    const sooner = await post(
      fixture,
      "pending",
      new Date(now + 2 * HOUR_MS),
      "sooner",
    )
    const missed = await post(
      fixture,
      "expired",
      new Date(now - HOUR_MS),
      "missed",
    )
    await post(fixture, "approved", new Date(now + HOUR_MS), "approved")
    await post(fixture, "rejected", new Date(now + HOUR_MS), "rejected")

    const pending = await socialPostApprovalService.listAwaiting({
      workspaceId: fixture.workspaceId,
    })
    const expired = await socialPostApprovalService.listAwaiting({
      state: "expired",
      workspaceId: fixture.workspaceId,
    })

    expect(pending.items.map((item) => item.id)).toEqual([sooner, later])
    expect(pending.items[0]?.approvalState).toBe("pending")
    expect(pending.nextCursor).toBeUndefined()
    expect(expired.items.map((item) => item.id)).toEqual([missed])
  })

  test("pages share no row, even when slots are equal, and another workspace never shows", async () => {
    const fixture = await makeFixture()
    const other = await makeFixture()
    const slot = new Date(Date.now() + 3 * HOUR_MS)
    const ids: string[] = []
    for (const text of ["a", "b", "c", "d", "e"]) {
      ids.push(await post(fixture, "pending", slot, text))
    }
    await post(other, "pending", slot, "foreign")

    const seen: string[] = []
    let cursor: { approvalSlotAt: Date; id: string } | undefined
    let pages = 0
    do {
      const page = await socialPostApprovalService.listAwaiting({
        cursor,
        limit: 2,
        workspaceId: fixture.workspaceId,
      })
      seen.push(...page.items.map((item) => item.id))
      cursor = page.nextCursor
      pages += 1
    } while (cursor && pages < 10)

    expect(pages).toBe(3)
    expect(seen).toEqual(ids)
    expect(new Set(seen).size).toBe(5)
  })

  test("marks the posts whose product changed, from one read of the shop for the whole page", async () => {
    const fixture = await makeFixture()
    const series = await aiSeriesService.create({
      createdById: fixture.userId,
      createdVia: "api",
      destinationIds: [fixture.destinationId],
      schedule: { kind: "daily", time: "09:00" },
      timezone: "UTC",
      topic: "Weekly coffee tips",
      workspaceId: fixture.workspaceId,
    })
    const withFacts = async (
      text: string,
      hours: number,
      facts: { name: string; price: string | null; productId: string } | null,
    ) => {
      const slot = new Date(Date.now() + hours * HOUR_MS)
      const id = await post(fixture, "pending", slot, text)
      await db.transaction(async (tx) => {
        await socialPostRecurrenceRepository.insertLedgerRow(
          {
            errorCode: null,
            localSlot: slot.toISOString().slice(0, 16).replace("T", " "),
            occurrenceAt: slot,
            outcome: "prepared",
            recurrenceId: series.id,
            socialPostId: id,
            workspaceId: fixture.workspaceId,
            writtenFacts: facts,
          },
          tx,
        )
      })
      return id
    }
    const cheap = {
      name: "Salted coffee",
      price: "39000 VND",
      productId: "501",
    }
    const gone = { name: "Old blend", price: "20000 VND", productId: "502" }
    const same = await withFacts("same", 2, { ...cheap, productId: "503" })
    const priced = await withFacts("priced", 3, cheap)
    const missing = await withFacts("missing", 4, gone)
    const plain = await withFacts("plain", 5, null)
    findStudioProductFacts.mockResolvedValue(
      new Map([
        [
          "501",
          {
            description: null,
            id: "501",
            name: "Salted coffee",
            price: "45000 VND",
          },
        ],
        [
          "503",
          {
            description: null,
            id: "503",
            name: "Salted coffee",
            price: "39000 VND",
          },
        ],
      ]),
    )

    const page = await socialPostApprovalService.listAwaiting({
      workspaceId: fixture.workspaceId,
    })

    const flag = (id: string) =>
      page.items.find((item) => item.id === id)?.factsChanged
    expect(flag(same)).toBeNull()
    expect(flag(plain)).toBeNull()
    expect(flag(priced)).toEqual({
      available: 1,
      newName: "Salted coffee",
      newPrice: "45000 VND",
      oldName: "Salted coffee",
      oldPrice: "39000 VND",
    })
    expect(flag(missing)).toMatchObject({ available: 0, oldName: "Old blend" })
    expect(findStudioProductFacts).toHaveBeenCalledOnce()
    expect(findStudioProductFacts.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining(["501", "502", "503"]),
    )
  })
})
