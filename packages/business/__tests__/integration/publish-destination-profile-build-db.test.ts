// @vitest-environment node

/**
 * Building a page profile against a real Postgres: two builds started together
 * both end up written (the version guard makes the loser read, merge and write
 * again), and a field the seller edits while a build runs is kept.
 *
 * Runs only against a configured local database after the approved migration
 * for `PublishDestinationProfile` was applied: `pnpm --filter
 * @chatbotx.io/business test:db`. Commits for real; every test deletes its rows.
 */

import { db, eq } from "@chatbotx.io/database/client"
import type { PageProfileData } from "@chatbotx.io/database/partials"
import {
  inboxModel,
  publishDestinationModel,
  publishDestinationProfileModel,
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
}))
vi.mock("../../src/publish-destination/credentials", () => ({
  loadPublishCredentials: async () => ({
    credentials: {
      accessToken: "token",
      destinationExternalId: "page-1",
      publisherKey: "facebook",
    },
    ok: true,
  }),
}))

const { publishDestinationProfileService } = await import(
  "../../src/social-post-ai/page-profile.service"
)

const databaseUrl = realDatabaseUrl()
const FIELD = { editedByUser: false, sources: [], value: "" }
const profile = (sells: string): PageProfileData => ({
  commonQuestions: { sources: [], value: [] },
  contact: FIELD,
  language: null,
  sells: { ...FIELD, value: sells },
  voice: FIELD,
})
const ops = {
  read: async () => ({
    facts: {
      about: "A shoe shop",
      address: null,
      category: null,
      description: null,
      hours: null,
      phone: null,
      website: null,
    },
    status: "ok" as const,
  }),
}

describe.skipIf(!databaseUrl)("page profile build on a real database", () => {
  const created: { userId: string; workspaceId: string }[] = []

  afterEach(async () => {
    for (const { userId, workspaceId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const makeFixture = async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `pdp-build-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `pdp-build-${suffix}`, ownerId: user.id })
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
    created.push({ userId: user.id, workspaceId: workspace.id })
    return { publishDestinationId: destination.id, workspaceId: workspace.id }
  }

  const rowOf = async (ref: { publishDestinationId: string }) =>
    await db.query.publishDestinationProfileModel.findFirst({
      where: {
        publishDestinationId: ref.publishDestinationId,
      },
    })

  test("two builds started together both succeed and leave one row", async () => {
    const ref = await makeFixture()
    const summarise = async () => profile("shoes")

    const results = await Promise.all([
      publishDestinationProfileService.build(ref, { ops, summarise }),
      publishDestinationProfileService.build(ref, { ops, summarise }),
    ])

    expect(results).toEqual(["ready", "ready"])
    const rows = await db
      .select()
      .from(publishDestinationProfileModel)
      .where(
        eq(
          publishDestinationProfileModel.publishDestinationId,
          ref.publishDestinationId,
        ),
      )
    expect(rows).toHaveLength(1)
    expect(rows[0].version).toBe(2)
    expect(rows[0].data.sells.value).toBe("shoes")
  })

  test("a field edited while a build runs is not overwritten", async () => {
    const ref = await makeFixture()
    await publishDestinationProfileService.build(ref, {
      ops,
      summarise: async () => profile("shoes"),
    })

    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const running = publishDestinationProfileService.build(ref, {
      ops,
      summarise: async () => {
        await gate
        return profile("rebuilt")
      },
    })
    await publishDestinationProfileService.update(ref, { sells: "my words" })
    release()
    await running

    const row = await rowOf(ref)
    expect(row?.data.sells).toMatchObject({
      editedByUser: true,
      value: "my words",
    })
    expect(row?.version).toBe(3)
  })
})
