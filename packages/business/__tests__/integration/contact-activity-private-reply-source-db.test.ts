// @vitest-environment node

/**
 * The private reply source against real PostgreSQL: the registered
 * `privateReplyReceived` / `channelPost` pair passes the table's pair CHECK,
 * a repeat of the same post keeps one row at the earliest time, and a
 * different post is a different row.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run
 * __tests__/integration/contact-activity-private-reply-source-db.test.ts`.
 * Every row is written under a workspace minted here and removed afterwards.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterAll, describe, expect, test } from "vitest"
import { contactActivityService } from "../../src/contact-activity/service"

const databaseUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()

describe.skipIf(!databaseUrl)("private reply source", () => {
  const workspaceIds: string[] = []
  const ownerIds: string[] = []

  const newContact = async () => {
    const [owner] = await db
      .insert(userModel)
      .values({
        email: `pr-source-${Date.now()}-${Math.random()}@example.test`,
      })
      .returning({ id: userModel.id })
    ownerIds.push(owner.id)
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "pr-source", ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    workspaceIds.push(workspace.id)
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace.id })
      .returning({ id: contactModel.id })
    return { workspaceId: workspace.id, contactId: contact.id }
  }

  const rows = async (workspaceId: string, contactId: string) =>
    (
      await db.execute<{
        referenceId: string
        firstOccurredAt: Date
      }>(sql`
        SELECT "referenceId"::text AS "referenceId", "firstOccurredAt"
        FROM "ContactActivity"
        WHERE "workspaceId" = ${workspaceId}::bigint
          AND "contactId" = ${contactId}::bigint
          AND "activityType" = 'privateReplyReceived'
          AND "referenceType" = 'channelPost'
        ORDER BY "referenceId"
      `)
    ).rows

  afterAll(async () => {
    for (const id of workspaceIds) {
      await db.execute(
        sql`DELETE FROM "ContactActivity" WHERE "workspaceId" = ${id}::bigint`,
      )
      await db.delete(contactModel).where(eq(contactModel.workspaceId, id))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
    }
    for (const id of ownerIds) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  test("a repeat keeps one row at the earliest time and another post adds a row", async () => {
    const { workspaceId, contactId } = await newContact()
    const record = (channelPostId: string, occurredAt: string) =>
      contactActivityService.recordPrivateReplySource({
        workspaceId,
        contactId,
        channelPostId,
        occurredAt: new Date(occurredAt),
      })

    await record("9001", "2026-12-02T00:00:00Z")
    await record("9001", "2026-12-01T00:00:00Z")
    await record("9001", "2026-12-03T00:00:00Z")
    await record("9002", "2026-12-02T00:00:00Z")

    const stored = await rows(workspaceId, contactId)
    expect(stored.map((row) => row.referenceId)).toEqual(["9001", "9002"])
    expect(new Date(stored[0].firstOccurredAt)).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    )
  })

  test("a provider post id that is not a bigint writes nothing", async () => {
    const { workspaceId, contactId } = await newContact()

    await contactActivityService.recordPrivateReplySource({
      workspaceId,
      contactId,
      channelPostId: "1234567_89abc",
      occurredAt: new Date(),
    })

    expect(await rows(workspaceId, contactId)).toEqual([])
  })
})
