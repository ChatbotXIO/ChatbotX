// @vitest-environment node

/**
 * The contact-filter fields that ask the inbox's own state (order status, Page
 * review, comment marked as order, comment during a livestream, bot state,
 * first message) against a real Postgres. Each test seeds a workspace of
 * contacts that differ in one respect, plus a look-alike in a second
 * workspace, and asserts the exact set of matching contacts. Every test runs
 * in a transaction that is always rolled back.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db:parallel inbox-state-contact-filter`.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import type {
  ConversationBotPauseReason,
  ConversationSourcePostLiveState,
  OrderStatus,
  ReviewRecommendation,
} from "../../src/partials"
import { buildContactWhere } from "../../src/queries/contact-filter"
import { relations } from "../../src/relations"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

type Condition = { field: string; operator: string; value?: unknown }

const HOUR_MS = 3_600_000

const seedWorkspace = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const [user] = await tx
    .insert(schema.userModel)
    .values({ email: `isf-${suffix}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: "isf", ownerId: user.id, timezone: "UTC" })
    .returning({ id: schema.workspaceModel.id })
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "isf",
      channel: "messenger",
      sourceId: `isf-page-${suffix}`,
      workspaceId: workspace.id,
    })
    .returning({ id: schema.inboxModel.id })
  return { workspaceId: workspace.id, inboxId: inbox.id }
}

type World = Awaited<ReturnType<typeof seedWorkspace>>

const seedContact = async (tx: DatabaseClient, { workspaceId }: World) => {
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId })
    .returning({ id: schema.contactModel.id })
  return contact.id
}

const seedConversation = (
  tx: DatabaseClient,
  { workspaceId }: World,
  contactId: string,
  values: {
    sourceId?: string
    firstCustomerMessageAt?: Date
    botEnabled?: boolean
    botResumeAt?: Date
    botPauseReason?: ConversationBotPauseReason
    orderMarkedAt?: Date
    sourcePostLiveState?: ConversationSourcePostLiveState
  } = {},
) =>
  tx
    .insert(schema.conversationModel)
    .values({ workspaceId, contactId, ...values })

let orderNumber = 1

const seedOrder = (
  tx: DatabaseClient,
  { workspaceId }: World,
  contactId: string,
  status: OrderStatus,
) =>
  tx.insert(schema.orderModel).values({
    workspaceId,
    contactId,
    status,
    number: orderNumber++,
    source: "manual",
    currency: "USD",
    subtotal: 0,
    discountTotal: 0,
    shippingTotal: 0,
    serviceFeeTotal: 0,
    taxTotal: 0,
    total: 0,
  })

const seedReview = async (
  tx: DatabaseClient,
  world: World,
  contactId: string,
  recommendation: ReviewRecommendation | null,
) => {
  const [review] = await tx
    .insert(schema.reviewModel)
    .values({
      workspaceId: world.workspaceId,
      inboxId: world.inboxId,
      provider: "facebook",
      providerReviewKey: `isf-${Math.random()}`,
      recommendation,
    })
    .returning({ id: schema.reviewModel.id })
  await seedConversation(tx, world, contactId, {
    sourceId: `review:${review.id}`,
  })
}

const matching = async (
  tx: DatabaseClient,
  workspaceId: string,
  condition: Condition,
): Promise<string[]> => {
  const where = buildContactWhere({
    workspaceId,
    contactFilter: { operator: "and", conditions: [condition] },
  })
  const rows = await tx.query.contactModel.findMany({
    where,
    columns: { id: true },
  })
  return rows.map((row) => row.id).sort()
}

const ids = (...values: string[]) => [...values].sort()

describe.skipIf(!databaseUrl)(
  "inbox-state contact filter fields against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (fn: (tx: DatabaseClient) => Promise<void>) =>
      withRolledBackTransaction(createDatabase(client), fn)

    test("orderStatus: any of, none of (never ordered included), no order at all", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const shipped = await seedContact(tx, world)
        await seedOrder(tx, world, shipped, "shipped")
        const cancelled = await seedContact(tx, world)
        await seedOrder(tx, world, cancelled, "cancelled")
        const both = await seedContact(tx, world)
        await seedOrder(tx, world, both, "pending")
        await seedOrder(tx, world, both, "shipped")
        const never = await seedContact(tx, world)
        const other = await seedWorkspace(tx)
        await seedOrder(tx, other, await seedContact(tx, other), "shipped")

        const query = (operator: string, value?: string[]) =>
          matching(tx, world.workspaceId, {
            field: "orderStatus",
            operator,
            value,
          })

        expect(await query("in", ["shipped"])).toEqual(ids(shipped, both))
        // Cancelled orders count: the status is what is asked.
        expect(await query("in", ["cancelled"])).toEqual(ids(cancelled))
        expect(await query("notIn", ["shipped"])).toEqual(ids(cancelled, never))
        expect(await query("isEmpty")).toEqual(ids(never))
        // An unknown value is ignored instead of reaching the enum cast.
        expect(await query("in", ["refunded", "shipped"])).toEqual(
          ids(shipped, both),
        )
      }))

    test("reviewRecommendation: recommends, does not, not stated, no review", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const positive = await seedContact(tx, world)
        await seedReview(tx, world, positive, "positive")
        const negative = await seedContact(tx, world)
        await seedReview(tx, world, negative, "negative")
        const unknown = await seedContact(tx, world)
        await seedReview(tx, world, unknown, null)
        const noReview = await seedContact(tx, world)
        await seedConversation(tx, world, noReview)
        const other = await seedWorkspace(tx)
        await seedReview(tx, other, await seedContact(tx, other), "positive")

        const query = (operator: string, value?: string[]) =>
          matching(tx, world.workspaceId, {
            field: "reviewRecommendation",
            operator,
            value,
          })

        expect(await query("in", ["positive"])).toEqual(ids(positive))
        expect(await query("in", ["unknown"])).toEqual(ids(unknown))
        expect(await query("in", ["negative", "unknown"])).toEqual(
          ids(negative, unknown),
        )
        expect(await query("notIn", ["positive"])).toEqual(
          ids(negative, unknown, noReview),
        )
        expect(await query("isEmpty")).toEqual(ids(noReview))
      }))

    test("orderMarked and commentedDuringLive read the contact's comment threads", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const markedLive = await seedContact(tx, world)
        await seedConversation(tx, world, markedLive, {
          sourceId: "post_1_comment_1",
          orderMarkedAt: new Date(),
          sourcePostLiveState: "live",
        })
        const plainComment = await seedContact(tx, world)
        await seedConversation(tx, world, plainComment, {
          sourceId: "post_1_comment_2",
          sourcePostLiveState: "notLive",
        })
        const unobserved = await seedContact(tx, world)
        await seedConversation(tx, world, unobserved, {
          sourceId: "post_1_comment_3",
        })
        const directOnly = await seedContact(tx, world)
        await seedConversation(tx, world, directOnly)
        const other = await seedWorkspace(tx)
        await seedConversation(tx, other, await seedContact(tx, other), {
          sourceId: "post_1_comment_1",
          orderMarkedAt: new Date(),
          sourcePostLiveState: "live",
        })

        const yesNo = async (field: string) => ({
          yes: await matching(tx, world.workspaceId, {
            field,
            operator: "eq",
            value: "true",
          }),
          no: await matching(tx, world.workspaceId, {
            field,
            operator: "eq",
            value: "false",
          }),
        })

        expect(await yesNo("orderMarked")).toEqual({
          yes: ids(markedLive),
          no: ids(plainComment, unobserved, directOnly),
        })
        // A comment whose live state was never observed is not live.
        expect(await yesNo("commentedDuringLive")).toEqual({
          yes: ids(markedLive),
          no: ids(plainComment, unobserved, directOnly),
        })
      }))

    test("botState follows the inbox rule on direct conversations", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const future = new Date(Date.now() + HOUR_MS)
        const past = new Date(Date.now() - HOUR_MS)
        const handling = await seedContact(tx, world)
        await seedConversation(tx, world, handling)
        const lapsed = await seedContact(tx, world)
        await seedConversation(tx, world, lapsed, {
          botEnabled: false,
          botResumeAt: past,
          botPauseReason: "flow",
        })
        const turnedOff = await seedContact(tx, world)
        await seedConversation(tx, world, turnedOff, {
          botEnabled: false,
          botPauseReason: "memberReply",
        })
        const legacyPause = await seedContact(tx, world)
        await seedConversation(tx, world, legacyPause, { botEnabled: false })
        const handedOver = await seedContact(tx, world)
        await seedConversation(tx, world, handedOver, {
          botEnabled: false,
          botResumeAt: future,
          botPauseReason: "aiHandoff",
        })
        // A paused comment thread is not a direct conversation.
        const commentOnly = await seedContact(tx, world)
        await seedConversation(tx, world, commentOnly, {
          sourceId: "post_1_comment_9",
          botEnabled: false,
          botPauseReason: "manual",
        })
        const other = await seedWorkspace(tx)
        await seedConversation(tx, other, await seedContact(tx, other), {
          botEnabled: false,
          botPauseReason: "flow",
        })

        const query = (operator: string, value: string[]) =>
          matching(tx, world.workspaceId, {
            field: "botState",
            operator,
            value,
          })

        expect(await query("in", ["handling"])).toEqual(ids(handling, lapsed))
        expect(await query("in", ["turnedOff"])).toEqual(
          ids(turnedOff, legacyPause),
        )
        expect(await query("in", ["handedOver"])).toEqual(ids(handedOver))
        expect(await query("notIn", ["handling"])).toEqual(
          ids(turnedOff, legacyPause, handedOver, commentOnly),
        )
      }))

    test("transferred to human by kind of pause, and the time the bot resumes", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const day = 24 * HOUR_MS
        // 10 days out at noon UTC, so the whole day is in the future.
        const resumeDay = new Date(Date.now() + 10 * day)
        resumeDay.setUTCHours(12, 0, 0, 0)
        const dayOf = (date: Date) => date.toISOString().slice(0, 10)
        const dayAfter = (date: Date) => dayOf(new Date(date.getTime() + day))

        const forever = await seedContact(tx, world)
        await seedConversation(tx, world, forever, { botEnabled: false })
        const scheduled = await seedContact(tx, world)
        await seedConversation(tx, world, scheduled, {
          botEnabled: false,
          botResumeAt: resumeDay,
        })
        const later = await seedContact(tx, world)
        await seedConversation(tx, world, later, {
          botEnabled: false,
          botResumeAt: new Date(resumeDay.getTime() + 5 * day),
        })
        // The pause is over but nothing has resumed the bot yet.
        const lapsed = await seedContact(tx, world)
        await seedConversation(tx, world, lapsed, {
          botEnabled: false,
          botResumeAt: new Date(Date.now() - HOUR_MS),
        })
        const running = await seedContact(tx, world)
        await seedConversation(tx, world, running)
        const noConversation = await seedContact(tx, world)
        // A comment thread paused without an end counts too, as for `eq`.
        const commentOnly = await seedContact(tx, world)
        await seedConversation(tx, world, commentOnly, {
          sourceId: "post_1_comment_9",
          botEnabled: false,
        })
        const other = await seedWorkspace(tx)
        await seedConversation(tx, other, await seedContact(tx, other), {
          botEnabled: false,
        })

        const transferred = (operator: string, value: string[]) =>
          matching(tx, world.workspaceId, {
            field: "conversationTransferredToHuman",
            operator,
            value,
          })
        const resumesAt = (operator: string, value: string | string[]) =>
          matching(tx, world.workspaceId, {
            field: "botResumesAt",
            operator,
            value,
          })

        expect(await transferred("in", ["scheduled"])).toEqual(
          ids(scheduled, later),
        )
        expect(await transferred("in", ["forever"])).toEqual(
          ids(forever, commentOnly),
        )
        const eqTrue = await matching(tx, world.workspaceId, {
          field: "conversationTransferredToHuman",
          operator: "eq",
          value: "true",
        })
        // Both kinds are exactly `eq true`, so saved filters keep their meaning.
        expect(await transferred("in", ["scheduled", "forever"])).toEqual(
          eqTrue,
        )
        expect(eqTrue).toEqual(ids(forever, scheduled, later, commentOnly))
        expect(await transferred("notIn", ["scheduled"])).toEqual(
          ids(forever, lapsed, running, noConversation, commentOnly),
        )
        expect(await transferred("notIn", ["forever"])).toEqual(
          ids(scheduled, later, lapsed, running, noConversation),
        )
        expect(await transferred("notIn", ["scheduled", "forever"])).toEqual(
          ids(lapsed, running, noConversation),
        )

        const resumeDate = dayOf(resumeDay)
        expect(await resumesAt("eq", resumeDate)).toEqual(ids(scheduled))
        expect(await resumesAt("gte", resumeDate)).toEqual(
          ids(scheduled, later),
        )
        expect(await resumesAt("gt", resumeDate)).toEqual(ids(later))
        expect(await resumesAt("lt", dayAfter(resumeDay))).toEqual(
          ids(scheduled),
        )
        expect(await resumesAt("lte", dayAfter(resumeDay))).toEqual(
          ids(scheduled),
        )
        expect(
          await resumesAt("isBetween", [
            resumeDate,
            dayOf(new Date(resumeDay.getTime() + day)),
          ]),
        ).toEqual(ids(scheduled))
        // A date in the past finds nothing: the lapsed pause and the
        // forever one never match.
        const yesterday = dayOf(new Date(Date.now() - day))
        expect(await resumesAt("eq", yesterday)).toEqual([])
        expect(await resumesAt("lt", yesterday)).toEqual([])
        expect(await resumesAt("lte", dayOf(new Date()))).toEqual([])
        expect(
          await resumesAt("isBetween", [
            dayOf(new Date(Date.now() - 3 * day)),
            yesterday,
          ]),
        ).toEqual([])
        // Neither a pause without an end nor a running bot is ever listed.
        expect(await resumesAt("gte", "2000-01-01")).toEqual(
          ids(scheduled, later),
        )
      }))

    test("firstMessageAt is the earliest first customer message of the contact", () =>
      run(async (tx) => {
        const world = await seedWorkspace(tx)
        const early = await seedContact(tx, world)
        await seedConversation(tx, world, early, {
          firstCustomerMessageAt: new Date("2026-11-20T10:00:00Z"),
        })
        await seedConversation(tx, world, early, {
          sourceId: "post_1_comment_4",
          firstCustomerMessageAt: new Date("2026-12-05T10:00:00Z"),
        })
        const december = await seedContact(tx, world)
        await seedConversation(tx, world, december, {
          firstCustomerMessageAt: new Date("2026-12-03T10:00:00Z"),
        })
        const neverWrote = await seedContact(tx, world)
        await seedConversation(tx, world, neverWrote)
        const other = await seedWorkspace(tx)
        await seedConversation(tx, other, await seedContact(tx, other), {
          firstCustomerMessageAt: new Date("2026-12-03T10:00:00Z"),
        })

        const query = (operator: string, value?: unknown) =>
          matching(tx, world.workspaceId, {
            field: "firstMessageAt",
            operator,
            value,
          })

        expect(await query("gte", "2026-12-01")).toEqual(ids(december))
        expect(await query("eq", "2026-11-20")).toEqual(ids(early))
        expect(await query("isBetween", ["2026-11-01", "2026-11-30"])).toEqual(
          ids(early),
        )
        // Not that day also finds the contact who never wrote.
        expect(await query("ne", "2026-12-03")).toEqual(ids(early, neverWrote))
        expect(await query("isEmpty")).toEqual(ids(neverWrote))
        expect(await query("isNotEmpty")).toEqual(ids(early, december))
      }))
  },
)
