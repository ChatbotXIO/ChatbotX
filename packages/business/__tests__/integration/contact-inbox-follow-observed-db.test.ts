// @vitest-environment node

/**
 * `contactInboxService.recordFollowsBusiness` / `refreshProfileSnapshot` on a
 * real PostgreSQL: a channel event writes `followsBusiness` only when it is
 * newer than the stored observation (an equal value still advances it),
 * decided in the UPDATE itself, so a redelivered or reordered event can never
 * undo a newer one. A fetch applies the same ordering to the follow state only, using the
 * time it started.
 *
 * Commits for real, so the workspace and owner are deleted afterwards. Skipped
 * unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  inboxModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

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

const { contactInboxService } = await import("../../src/contact-inbox/service")

const T0 = new Date("2026-12-20T10:00:00.000Z")
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000)

describe.skipIf(!realDatabaseUrl())("follow state ordering", () => {
  let workspaceId = ""
  let userId = ""
  let inboxId = ""

  beforeAll(async () => {
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `follow-${suffix}@example.test` })
      .returning({ id: userModel.id })
    userId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `follow-${suffix}`, ownerId: userId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId,
        name: "LINE",
        channel: "line",
        sourceId: `follow-${suffix}`,
      })
      .returning({ id: inboxModel.id })
    inboxId = inbox.id
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, userId))
  })

  const newContactInbox = async (): Promise<string> => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId,
        channel: "line",
        source: "line",
        sourceId: `follow-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    return contactInbox.id
  }

  const record = (
    contactInboxId: string,
    followsBusiness: boolean,
    observedAt: Date,
  ) =>
    contactInboxService.recordFollowsBusiness({
      contactInboxId,
      inboxId,
      followsBusiness,
      observedAt,
    })

  const read = async (contactInboxId: string) => {
    const row = await db.query.contactInboxModel.findFirst({
      where: { id: contactInboxId },
      columns: { followsBusiness: true, followsBusinessObservedAt: true },
    })
    return {
      follows: row?.followsBusiness ?? null,
      observed: row?.followsBusinessObservedAt?.getTime() ?? null,
    }
  }

  test("the first event writes the value and its time", async () => {
    const id = await newContactInbox()

    await record(id, true, at(0))

    expect(await read(id)).toEqual({ follows: true, observed: at(0).getTime() })
  })

  test("a redelivered older follow never undoes a newer unfollow", async () => {
    const id = await newContactInbox()

    await record(id, true, at(0))
    await record(id, false, at(1))
    await record(id, true, at(0))

    expect(await read(id)).toEqual({
      follows: false,
      observed: at(1).getTime(),
    })
  })

  test("a newer event replaces an older one", async () => {
    const id = await newContactInbox()

    await record(id, false, at(1))
    await record(id, true, at(2))

    expect(await read(id)).toEqual({ follows: true, observed: at(2).getTime() })
  })

  test("a newer event with the same value advances the time, so a late older opposite event stays out", async () => {
    const id = await newContactInbox()

    await record(id, true, at(0))
    await record(id, true, at(5))
    await record(id, false, at(2))

    expect(await read(id)).toEqual({ follows: true, observed: at(5).getTime() })
  })

  test("interleaved concurrent deliveries settle on the newest event", async () => {
    const id = await newContactInbox()

    await Promise.all([
      record(id, true, at(3)),
      record(id, false, at(1)),
      record(id, false, at(4)),
      record(id, true, at(2)),
    ])

    expect(await read(id)).toEqual({
      follows: false,
      observed: at(4).getTime(),
    })
  })

  const fetchFacts = (
    contactInboxId: string,
    observedAt: Date,
    snapshot: Partial<{
      followsBusiness: boolean | null
      followerCount: number | null
    }> = {},
  ) =>
    contactInboxService.refreshProfileSnapshot({
      contactInboxId,
      inboxId,
      observedAt,
      snapshot: {
        followsBusiness: null,
        businessFollowsContact: null,
        accountVerified: null,
        followerCount: null,
        ...snapshot,
      },
    })

  test("a fetch writes the follow state and its start time, and returns what is stored", async () => {
    const id = await newContactInbox()

    const stored = await fetchFacts(id, at(0), {
      followsBusiness: true,
      followerCount: 9,
    })

    expect(stored).toMatchObject({ followsBusiness: true, followerCount: 9 })
    expect(await read(id)).toEqual({ follows: true, observed: at(0).getTime() })
  })

  test("a webhook that arrives while a fetch is in flight is not overwritten by its older answer", async () => {
    const id = await newContactInbox()
    const fetchStartedAt = at(0)

    await record(id, false, at(1))
    const stored = await fetchFacts(id, fetchStartedAt, {
      followsBusiness: true,
      followerCount: 12,
    })

    // The follow state keeps the newer event; the unordered column still lands.
    expect(stored).toMatchObject({ followsBusiness: false, followerCount: 12 })
    expect(await read(id)).toEqual({
      follows: false,
      observed: at(1).getTime(),
    })
  })

  test("a provider null keeps the stored value, and the returned snapshot says so", async () => {
    const id = await newContactInbox()
    await record(id, true, at(0))

    const stored = await fetchFacts(id, at(5), { followerCount: 3 })

    expect(stored).toMatchObject({ followsBusiness: true, followerCount: 3 })
    expect(await read(id)).toEqual({ follows: true, observed: at(0).getTime() })
  })

  test("a fetch that learns nothing writes nothing and returns the values stored now", async () => {
    const id = await newContactInbox()
    await record(id, true, at(0))
    await record(id, false, at(1))

    expect(await fetchFacts(id, at(0))).toMatchObject({
      followsBusiness: false,
    })
    expect(await read(id)).toEqual({
      follows: false,
      observed: at(1).getTime(),
    })
  })

  test("a fetch for a contact inbox that no longer exists returns null, whether or not it learned anything", async () => {
    const id = await newContactInbox()
    await db.delete(contactInboxModel).where(eq(contactInboxModel.id, id))

    expect(await fetchFacts(id, at(0))).toBeNull()
    expect(await fetchFacts(id, at(0), { followerCount: 1 })).toBeNull()
  })

  test("a failing cache invalidation never fails the committed write", async () => {
    const { invalidateCacheByTags } = await import("@chatbotx.io/redis")
    vi.mocked(invalidateCacheByTags).mockRejectedValueOnce(new Error("redis"))
    const id = await newContactInbox()

    await expect(record(id, true, at(0))).resolves.toBeUndefined()
    expect(await read(id)).toEqual({ follows: true, observed: at(0).getTime() })
  })

  test("a known row with the same value and a stamp not older than the event skips the write; an older stamp still advances it", async () => {
    const id = await newContactInbox()
    await record(id, true, at(0))
    const known = (stamp: Date) => ({
      followsBusiness: true,
      followsBusinessObservedAt: stamp,
    })

    await contactInboxService.recordFollowsBusiness({
      contactInboxId: id,
      inboxId,
      followsBusiness: true,
      observedAt: at(-5),
      known: known(at(0)),
    })
    expect((await read(id)).observed).toBe(at(0).getTime())

    await contactInboxService.recordFollowsBusiness({
      contactInboxId: id,
      inboxId,
      followsBusiness: true,
      observedAt: at(5),
      known: known(at(0)),
    })
    expect((await read(id)).observed).toBe(at(5).getTime())
  })

  test("a live fetch keeps the stored time when it knows nothing about following", async () => {
    const id = await newContactInbox()
    await record(id, true, at(0))

    await fetchFacts(id, at(9))

    expect(await read(id)).toEqual({ follows: true, observed: at(0).getTime() })
  })
})
