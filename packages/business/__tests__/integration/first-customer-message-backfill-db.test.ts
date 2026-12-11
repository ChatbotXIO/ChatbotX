// @vitest-environment node

/**
 * `conversationService.backfillFirstCustomerMessageBatch`: one keyset batch of
 * the `firstCustomerMessageAt` backfill (conversations of every workspace
 * created before a cutoff, whatever their marker) against real PostgreSQL (the Message
 * table of the main database, which is the one message shard when none is
 * registered). The fixture is committed and deleted again in `afterAll`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  inboxModel,
  messageModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { minIdAtOrAfter } from "@chatbotx.io/utils"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
}))

/** Workspaces the owner guard reports as frozen (it skips them with a bare return). */
const blockedWorkspaceIds = vi.hoisted(() => new Set<string>())
vi.mock("../../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  withBlockedOwnerGuard: async (
    workspaceId: string,
    fn: () => Promise<unknown>,
  ) => (blockedWorkspaceIds.has(workspaceId) ? undefined : await fn()),
}))

const { conversationService } = await import("../../src/conversation/service")

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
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

const databaseUrl = realDatabaseUrl()

const T0 = new Date("2026-10-18T09:00:00.000Z")
/**
 * The run's cutoff, and a creation time safely before it for the fixtures.
 * Fixture ids are minted at `CREATED`, and a walk covers every id from there
 * to the cutoff's bound, so these sit in 2004: just after the id epoch and
 * before any real conversation, which keeps the walks on the fixtures only.
 */
const CUTOFF = new Date("2004-03-01T08:00:00.000Z")
const CREATED = new Date("2004-03-01T07:00:00.000Z")
const LATER_CUTOFF = new Date("2004-03-01T08:30:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)

describe.skipIf(!databaseUrl)("firstCustomerMessageAt backfill batch", () => {
  const ownerIds: string[] = []
  let workspaceId: string
  let otherWorkspaceId: string
  let contactInboxId: string
  let otherContactInboxId: string

  const newWorkspace = async (name: string): Promise<string> => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `${name}-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerIds.push(owner.id)
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    return workspace.id
  }

  const newContactInbox = async (workspace: string): Promise<string> => {
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        workspaceId: workspace,
        name: "Telegram",
        channel: "telegram",
        sourceId: `fcm-${workspace}`,
      })
      .returning({ id: inboxModel.id })
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace })
      .returning({ id: contactModel.id })
    const [contactInbox] = await db
      .insert(contactInboxModel)
      .values({
        contactId: contact.id,
        originalContactId: contact.id,
        inboxId: inbox.id,
        channel: "telegram",
        source: "telegram",
        sourceId: `fcm-${contact.id}`,
      })
      .returning({ id: contactInboxModel.id })
    return contactInbox.id
  }

  type Message = { offset: number; sender: "contact" | "user" }

  const newConversation = async (
    messages: Message[],
    options: {
      createdAt?: Date
      first?: Date
      /** When the id was minted; defaults to `CREATED`, inside the walk's id bound. */
      idMintedAt?: Date
      workspace?: string
    } = {},
  ): Promise<string> => {
    const owningWorkspace = options.workspace ?? workspaceId
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: owningWorkspace })
      .returning({ id: contactModel.id })
    const [conversation] = await db
      .insert(conversationModel)
      .values({
        id: nextId(options.idMintedAt ?? CREATED),
        workspaceId: owningWorkspace,
        contactId: contact.id,
        firstCustomerMessageAt: options.first ?? null,
        createdAt: options.createdAt ?? CREATED,
      })
      .returning({ id: conversationModel.id })
    if (messages.length > 0) {
      await db.insert(messageModel).values(
        messages.map(({ offset, sender }) => ({
          workspaceId: owningWorkspace,
          conversationId: conversation.id,
          contactInboxId:
            owningWorkspace === workspaceId
              ? contactInboxId
              : otherContactInboxId,
          createdAt: at(offset),
          messageType:
            sender === "contact"
              ? ("incoming" as const)
              : ("outgoing" as const),
          senderType: sender,
          contentType: "text" as const,
          type: "message" as const,
          text: "hi",
        })),
      )
    }
    return conversation.id
  }

  const firstOf = async (id: string): Promise<number | null> => {
    const row = await db.query.conversationModel.findFirst({
      where: { id },
      columns: { firstCustomerMessageAt: true },
    })
    return row?.firstCustomerMessageAt?.getTime() ?? null
  }

  // Fixture ids are minted at a chosen time (the walk is bounded by id), then
  // increase with a sequence so creation order is id order.
  let sequence = 0
  const nextId = (mintedAt: Date): string => {
    sequence += 1
    return (BigInt(minIdAtOrAfter(mintedAt)) + BigInt(sequence)).toString()
  }

  /** The id just before every `CREATED`-minted fixture created after this call: the walk starts after it. */
  const walkStart = (): string =>
    (BigInt(minIdAtOrAfter(CREATED)) + BigInt(sequence)).toString()

  beforeAll(async () => {
    workspaceId = await newWorkspace("fcm-backfill")
    otherWorkspaceId = await newWorkspace("fcm-backfill-other")
    contactInboxId = await newContactInbox(workspaceId)
    otherContactInboxId = await newContactInbox(otherWorkspaceId)
  })

  afterEach(() => {
    blockedWorkspaceIds.clear()
  })

  afterAll(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await db.delete(messageModel).where(eq(messageModel.workspaceId, id))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, id))
    }
    for (const id of ownerIds) {
      await db.delete(userModel).where(eq(userModel.id, id))
    }
  })

  test("corrects a value stamped too late and fills an unknown one; a conversation without a customer message stays unknown", async () => {
    const after = walkStart()
    const tooLate = await newConversation(
      [
        { offset: 50, sender: "user" },
        { offset: 300, sender: "contact" },
        { offset: 120, sender: "contact" },
      ],
      { first: at(300) },
    )
    const unknown = await newConversation([{ offset: 400, sender: "contact" }])
    const botOnly = await newConversation([{ offset: 10, sender: "user" }])

    const batch = await conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: after,
      cutoff: LATER_CUTOFF,
      limit: 3,
    })

    expect(batch).toEqual({
      conversationCount: 3,
      changedCount: 2,
      lastConversationId: botOnly,
      skippedWorkspaceIds: [],
    })
    expect(await firstOf(tooLate)).toBe(at(120).getTime())
    expect(await firstOf(unknown)).toBe(at(400).getTime())
    expect(await firstOf(botOnly)).toBeNull()
  })

  test("a conversation created at or after the cutoff is not visited; one created before it is", async () => {
    const after = walkStart()
    const atCutoff = await newConversation(
      [{ offset: 100, sender: "contact" }],
      {
        createdAt: CUTOFF,
      },
    )
    const before = await newConversation([{ offset: 100, sender: "contact" }], {
      createdAt: new Date(CUTOFF.getTime() - 1),
    })

    const batch = await conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: after,
      cutoff: CUTOFF,
      limit: 100,
    })

    expect(batch.lastConversationId).toBe(before)
    expect(await firstOf(atCutoff)).toBeNull()
    expect(await firstOf(before)).toBe(at(100).getTime())
  })

  test("a conversation whose id is far above the cutoff is not visited even with a backdated createdAt, and an empty walk ends", async () => {
    const after = walkStart()
    // Its id is minted two hours past the cutoff, beyond the id bound.
    const aboveBound = await newConversation(
      [{ offset: 100, sender: "contact" }],
      {
        createdAt: new Date(CUTOFF.getTime() - 1),
        idMintedAt: new Date(CUTOFF.getTime() + 2 * 60 * 60 * 1000),
      },
    )

    const batch = await conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: after,
      cutoff: CUTOFF,
      limit: 100,
    })

    expect(batch).toEqual({
      conversationCount: 0,
      changedCount: 0,
      lastConversationId: null,
      skippedWorkspaceIds: [],
    })
    expect(await firstOf(aboveBound)).toBeNull()
  })

  test("a batch spanning workspaces handles each one; a frozen one is skipped, reported, and the cursor passes it", async () => {
    const after = walkStart()
    const ownA = await newConversation([{ offset: 100, sender: "contact" }])
    const frozen = await newConversation([{ offset: 100, sender: "contact" }], {
      workspace: otherWorkspaceId,
    })
    const ownB = await newConversation([{ offset: 200, sender: "contact" }])
    blockedWorkspaceIds.add(otherWorkspaceId)

    const batch = await conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: after,
      cutoff: LATER_CUTOFF,
      limit: 3,
    })

    expect(batch).toEqual({
      conversationCount: 3,
      changedCount: 2,
      lastConversationId: ownB,
      skippedWorkspaceIds: [otherWorkspaceId],
    })
    expect(await firstOf(ownA)).toBe(at(100).getTime())
    expect(await firstOf(ownB)).toBe(at(200).getTime())
    expect(await firstOf(frozen)).toBeNull()
  })

  test("walks in keyset batches and a retried run changes nothing", async () => {
    const after = walkStart()
    const [first, second, third] = [
      await newConversation([
        { offset: 700, sender: "contact" },
        { offset: 200, sender: "contact" },
      ]),
      await newConversation([{ offset: 300, sender: "contact" }]),
      await newConversation([{ offset: 400, sender: "contact" }]),
    ]
    const run = (afterConversationId: string, limit: number) =>
      conversationService.backfillFirstCustomerMessageBatch({
        afterConversationId,
        cutoff: LATER_CUTOFF,
        limit,
      })

    const firstBatch = await run(after, 2)
    expect(firstBatch.lastConversationId).toBe(second)
    expect(await firstOf(third)).toBeNull()

    const lastBatch = await run(second, 2)
    expect(lastBatch).toMatchObject({
      conversationCount: 1,
      lastConversationId: third,
    })
    await run(after, 3)

    expect(await firstOf(first)).toBe(at(200).getTime())
    expect(await firstOf(third)).toBe(at(400).getTime())
  })

  const xminOf = async (ids: string[]): Promise<Map<string, string>> => {
    const { rows } = await db.execute<{ id: string; xmin: string }>(
      sql`SELECT id::text AS id, xmin::text AS xmin FROM "Conversation" WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}::bigint`),
        sql`, `,
      )})`,
    )
    return new Map(rows.map((row) => [row.id, row.xmin]))
  }

  test("a row that is already correct is never physically rewritten (xmin unchanged), and a second run changes nothing", async () => {
    const after = walkStart()
    const correct = await newConversation(
      [
        { offset: 90, sender: "contact" },
        { offset: 500, sender: "contact" },
      ],
      { first: at(90) },
    )
    const earlierThanTrue = await newConversation(
      [{ offset: 300, sender: "contact" }],
      { first: at(100) },
    )
    const stale = await newConversation([{ offset: 200, sender: "contact" }], {
      first: at(900),
    })
    const unknown = await newConversation([{ offset: 40, sender: "contact" }])
    const ids = [correct, earlierThanTrue, stale, unknown]
    const run = () =>
      conversationService.backfillFirstCustomerMessageBatch({
        afterConversationId: after,
        cutoff: LATER_CUTOFF,
        limit: 10,
      })
    const before = await xminOf(ids)

    const first = await run()
    const afterFirst = await xminOf(ids)

    expect(first.changedCount).toBe(2)
    expect(afterFirst.get(correct)).toBe(before.get(correct))
    // The marker only moves backwards: a value already earlier than the first
    // message that is stored is left alone, as the live writers leave it.
    expect(afterFirst.get(earlierThanTrue)).toBe(before.get(earlierThanTrue))
    expect(afterFirst.get(stale)).not.toBe(before.get(stale))
    expect(afterFirst.get(unknown)).not.toBe(before.get(unknown))
    expect(await firstOf(stale)).toBe(at(200).getTime())

    const second = await run()
    expect(second.changedCount).toBe(0)
    expect(await xminOf(ids)).toEqual(afterFirst)
  })

  test("a live writer racing the batch never loses: the marker converges on the earliest of both", async () => {
    const after = walkStart()
    // The live writer stamps an earlier time than any stored message.
    const liveEarlier = await newConversation(
      [{ offset: 400, sender: "contact" }],
      { first: at(900) },
    )
    // The live writer stamps a later time than the stored earliest message.
    const liveLater = await newConversation([
      { offset: 300, sender: "contact" },
    ])
    const liveWorkspaceId = workspaceId

    await Promise.all([
      conversationService.backfillFirstCustomerMessageBatch({
        afterConversationId: after,
        cutoff: LATER_CUTOFF,
        limit: 10,
      }),
      conversationService.updateFlowStepState({
        workspaceId: liveWorkspaceId,
        conversationId: liveEarlier,
        firstCustomerMessageAt: at(100),
      }),
      conversationService.updateFlowStepState({
        workspaceId: liveWorkspaceId,
        conversationId: liveLater,
        firstCustomerMessageAt: at(700),
      }),
    ])

    expect(await firstOf(liveEarlier)).toBe(at(100).getTime())
    expect(await firstOf(liveLater)).toBe(at(300).getTime())
  })

  test("only the walked conversations are written: another workspace's older rows are outside the cursor range", async () => {
    const after = walkStart()
    const own = await newConversation([{ offset: 10, sender: "contact" }])
    const [foreign] = [
      await newConversation([{ offset: 20, sender: "contact" }], {
        workspace: otherWorkspaceId,
        idMintedAt: new Date(CREATED.getTime() - 60_000),
      }),
    ]
    const foreignBefore = await xminOf([foreign])

    await conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId: after,
      cutoff: LATER_CUTOFF,
      limit: 10,
    })

    expect(await firstOf(own)).toBe(at(10).getTime())
    expect(await firstOf(foreign)).toBeNull()
    expect(await xminOf([foreign])).toEqual(foreignBefore)
  })
})
