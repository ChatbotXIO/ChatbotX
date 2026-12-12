// @vitest-environment node

/**
 * `conversationService.backfillFirstCustomerMessageBatch`: one step of the
 * `firstCustomerMessageAt` backfill (every conversation created before the run
 * start, whatever its marker, selected in SQL; the write only fills or lowers) against real
 * PostgreSQL (the Message table of the main database, which is the one message
 * shard when none is registered; the minimum over several shards is covered by
 * `packages/database/__tests__/integration/sharded-message-earliest-contact.test.ts`).
 * The fixture is committed and deleted again in `afterAll`.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db`.
 */

import {
  db,
  eq,
  isStatementTimeoutError,
  type StatementTimeout,
  sql,
} from "@chatbotx.io/database/client"
import { listFirstCustomerMessageCandidates } from "@chatbotx.io/database/repositories"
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
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

const { emit } = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/event-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/event-bus")>()),
  emit,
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
 * The run start, and a creation time safely before it for the fixtures.
 * Fixture ids are minted at `CREATED`, and a walk covers every id from there
 * to the run start's bound, so these sit in 2004: just after the id epoch and
 * before any real conversation, which keeps the walks on the fixtures only.
 */
const CREATED = new Date("2004-03-01T07:00:00.000Z")
/** The run's own start: conversations created at or after it are the live writers'. */
const RUN_START = new Date("2004-03-01T08:30:00.000Z")
const at = (offsetSeconds: number): Date =>
  new Date(T0.getTime() + offsetSeconds * 1000)
/** A time well before `T0` (an old message). */
const earlier = (offsetSeconds: number): Date =>
  new Date(CREATED.getTime() + 60_000 + offsetSeconds * 1000)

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

  type Message = {
    /** Seconds after `T0`, or an absolute time. */
    offset?: number
    time?: Date
    sender: "contact" | "user" | "bot" | "system" | "api"
    /** A contact reaction is an activity row, never a customer message. */
    reaction?: boolean
  }

  const messageTypeOf = ({
    sender,
    reaction,
  }: Pick<Message, "sender" | "reaction">) => {
    if (reaction) {
      return "activity" as const
    }
    return sender === "contact" ? ("incoming" as const) : ("outgoing" as const)
  }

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
        messages.map(({ offset, time, sender, reaction }) => ({
          workspaceId: owningWorkspace,
          conversationId: conversation.id,
          contactInboxId:
            owningWorkspace === workspaceId
              ? contactInboxId
              : otherContactInboxId,
          createdAt: time ?? at(offset ?? 0),
          messageType: messageTypeOf({ sender, reaction }),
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

  type Step = Awaited<
    ReturnType<typeof conversationService.backfillFirstCustomerMessageBatch>
  >

  const stepOf = (
    afterConversationId: string | null,
    overrides: {
      runStart?: Date
      limit?: number
      scanWindowRows?: number
      maxWindows?: number
      statementTimeout?: StatementTimeout
    } = {},
  ): Promise<Step> =>
    conversationService.backfillFirstCustomerMessageBatch({
      afterConversationId,
      runStart: overrides.runStart ?? RUN_START,
      statementTimeout: overrides.statementTimeout ?? "30s",
      limit: overrides.limit ?? 100,
      scanWindowRows: overrides.scanWindowRows ?? 1000,
      maxWindows: overrides.maxWindows ?? 10,
    })

  /** Steps until `done`, as the job chain does; returns the steps taken. */
  const runToEnd = async (
    afterConversationId: string | null,
    overrides: Parameters<typeof stepOf>[1] = {},
  ): Promise<Step[]> => {
    const steps: Step[] = []
    let cursor = afterConversationId
    for (let guard = 0; guard < 200; guard += 1) {
      const step = await stepOf(cursor, overrides)
      steps.push(step)
      if (step.done) {
        return steps
      }
      cursor = step.lastConversationId
    }
    throw new Error("the walk did not end")
  }

  const xminOf = async (ids: string[]): Promise<Map<string, string>> => {
    const { rows } = await db.execute<{ id: string; xmin: string }>(
      sql`SELECT id::text AS id, xmin::text AS xmin FROM "Conversation" WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}::bigint`),
        sql`, `,
      )})`,
    )
    return new Map(rows.map((row) => [row.id, row.xmin]))
  }

  beforeAll(async () => {
    workspaceId = await newWorkspace("fcm-backfill")
    otherWorkspaceId = await newWorkspace("fcm-backfill-other")
    contactInboxId = await newContactInbox(workspaceId)
    otherContactInboxId = await newContactInbox(otherWorkspaceId)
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

  test("every row created before the run start is visited whatever its marker; a marked row is never rewritten or raised", async () => {
    const after = walkStart()
    const justBefore = new Date(RUN_START.getTime() - 1)
    const unknown = await newConversation([
      { offset: 400, sender: "contact" },
      { offset: 900, sender: "contact" },
    ])
    // Non-NULL markers are candidates too, but the write only ever lowers.
    const correct = await newConversation([{ offset: 50, sender: "contact" }], {
      first: at(50),
    })
    const earlierThanMessages = await newConversation(
      [{ offset: 500, sender: "contact" }],
      { first: at(100) },
    )
    // Created while the deploy was rolling out (an old worker never wrote it).
    const rollingGap = await newConversation(
      [{ offset: 100, sender: "contact" }],
      { createdAt: new Date(RUN_START.getTime() - 60_000) },
    )
    const createdAtRunStart = await newConversation(
      [{ offset: 100, sender: "contact" }],
      { createdAt: RUN_START },
    )
    const createdAfter = await newConversation(
      [{ offset: 100, sender: "contact" }],
      { createdAt: new Date(RUN_START.getTime() + 1000) },
    )
    const noMessages = await newConversation([])
    const notCustomer = await newConversation([
      { offset: 10, sender: "user" },
      { offset: 11, sender: "bot" },
      { offset: 12, sender: "system" },
      { offset: 13, sender: "api" },
      { offset: 14, sender: "contact", reaction: true },
    ])
    const sameMs = await newConversation([
      { offset: 700, sender: "contact" },
      { offset: 700, sender: "contact" },
      { offset: 701, sender: "contact" },
    ])
    const spread = await newConversation([
      { time: new Date("2031-01-01T00:00:00Z"), sender: "contact" },
      { time: new Date("2005-06-01T00:00:00Z"), sender: "contact" },
      { offset: 5, sender: "contact" },
    ])
    const justBeforeRunStart = await newConversation(
      [{ offset: 20, sender: "contact" }],
      { createdAt: justBefore },
    )
    const ids = [
      correct,
      earlierThanMessages,
      createdAtRunStart,
      createdAfter,
      noMessages,
      notCustomer,
    ]
    const before = await xminOf(ids)

    const steps = await runToEnd(after)
    const total = steps.reduce(
      (sum, step) => ({
        candidates: sum.candidates + step.candidateCount,
        changed: sum.changed + step.changedCount,
      }),
      { candidates: 0, changed: 0 },
    )

    expect(await firstOf(unknown)).toBe(at(400).getTime())
    expect(await firstOf(correct)).toBe(at(50).getTime())
    expect(await firstOf(earlierThanMessages)).toBe(at(100).getTime())
    expect(await firstOf(rollingGap)).toBe(at(100).getTime())
    expect(await firstOf(createdAtRunStart)).toBeNull()
    expect(await firstOf(createdAfter)).toBeNull()
    expect(await firstOf(noMessages)).toBeNull()
    expect(await firstOf(notCustomer)).toBeNull()
    expect(await firstOf(sameMs)).toBe(at(700).getTime())
    expect(await firstOf(spread)).toBe(
      new Date("2005-06-01T00:00:00Z").getTime(),
    )
    expect(await firstOf(justBeforeRunStart)).toBe(at(20).getTime())
    // Written: unknown, rollingGap, sameMs, spread, justBeforeRunStart.
    expect(total.changed).toBe(5)
    // Candidates: those five, the two rows with no contact message
    // (noMessages, notCustomer) and the two marked rows (correct,
    // earlierThanMessages); never a row created at or after the run start.
    expect(total.candidates).toBe(9)
    // A marked row is read but never rewritten, and never raised.
    expect(await xminOf(ids)).toEqual(before)
  })

  test("a second run changes nothing and rewrites nothing; a retried (duplicate) step 0 changes nothing", async () => {
    const after = walkStart()
    const rows = [
      await newConversation([{ offset: 40, sender: "contact" }]),
      await newConversation([
        { time: earlier(5), sender: "contact" },
        { offset: 9, sender: "contact" },
      ]),
      await newConversation([{ offset: 70, sender: "contact" }], {
        first: at(70),
      }),
    ]
    const firstRun = await runToEnd(after)
    const afterFirst = await xminOf(rows)

    expect(firstRun.reduce((n, step) => n + step.changedCount, 0)).toBe(2)
    expect(await firstOf(rows[1] ?? "")).toBe(earlier(5).getTime())

    const secondRun = await runToEnd(after)
    expect(secondRun.reduce((n, step) => n + step.changedCount, 0)).toBe(0)
    // A rerun is a full pass: every row is a candidate again, none is changed.
    expect(secondRun.reduce((n, step) => n + step.candidateCount, 0)).toBe(3)
    expect(await xminOf(rows)).toEqual(afterFirst)

    // The first step replayed (a retried or duplicated job) changes nothing.
    const replay = await stepOf(after, { limit: 2 })
    expect(replay.changedCount).toBe(0)
    expect(await xminOf(rows)).toEqual(afterFirst)
  })

  test("a row a concurrent writer fixed between the select and the write is neither rewritten nor counted", async () => {
    const after = walkStart()
    const raced = await newConversation([
      { offset: 300, sender: "contact" },
      { offset: 600, sender: "contact" },
    ])
    const untouched = await newConversation([
      { offset: 310, sender: "contact" },
    ])
    const selected = await listFirstCustomerMessageCandidates({
      afterConversationId: after,
      runStart: RUN_START,
      limit: 10,
      upToConversationId: null,
      statementTimeout: "30s",
    })
    expect(selected.map((row) => row.id)).toEqual([raced, untouched])

    // A live writer stores the true earliest (at(300)) after the select.
    await conversationService.updateFlowStepState({
      workspaceId,
      conversationId: raced,
      firstCustomerMessageAt: at(300),
    })
    const fixedXmin = await xminOf([raced])

    const atText = (offset: number) =>
      at(offset).toISOString().replace("Z", "000Z")
    const changed = await conversationService.setFirstCustomerMessageIfEarlier({
      rows: [
        {
          conversationId: raced,
          firstCustomerMessageAt: atText(300),
          workspaceId,
        },
        {
          conversationId: untouched,
          firstCustomerMessageAt: atText(310),
          workspaceId,
        },
      ],
      statementTimeout: "30s",
    })

    expect(changed).toBe(1)
    expect(await xminOf([raced])).toEqual(fixedXmin)
    // A later proposed value never replaces an earlier stored one either.
    expect(
      await conversationService.setFirstCustomerMessageIfEarlier({
        rows: [
          {
            conversationId: untouched,
            firstCustomerMessageAt: atText(999),
            workspaceId,
          },
        ],
        statementTimeout: "30s",
      }),
    ).toBe(0)
    expect(await firstOf(untouched)).toBe(at(310).getTime())
  })

  test("a conversation whose id is far above the run start is not visited even with a backdated createdAt, and an empty walk ends", async () => {
    const after = walkStart()
    // Its id is minted two hours past the run start, beyond the id bound.
    const aboveBound = await newConversation(
      [{ offset: 100, sender: "contact" }],
      {
        createdAt: new Date(RUN_START.getTime() - 1),
        idMintedAt: new Date(RUN_START.getTime() + 2 * 60 * 60 * 1000),
      },
    )

    const step = await stepOf(after)

    expect(step).toEqual({
      candidateCount: 0,
      changedCount: 0,
      windowCount: 1,
      lastConversationId: after,
      done: true,
      workspaceCount: 0,
    })
    expect(await firstOf(aboveBound)).toBeNull()
  })

  test("a step over two workspaces gives each conversation its own earliest, even for a workspace scheduled for deletion", async () => {
    const after = walkStart()
    const own = await newConversation([
      { offset: 300, sender: "contact" },
      { offset: 100, sender: "contact" },
    ])
    const other = await newConversation(
      [
        { offset: 50, sender: "contact" },
        { offset: 400, sender: "contact" },
      ],
      { workspace: otherWorkspaceId },
    )
    await db
      .update(workspaceModel)
      .set({ scheduledDeletionAt: new Date(Date.now() + 86_400_000) })
      .where(eq(workspaceModel.id, otherWorkspaceId))

    try {
      const step = await stepOf(after)

      expect(step).toMatchObject({ workspaceCount: 2, changedCount: 2 })
      expect(await firstOf(own)).toBe(at(100).getTime())
      expect(await firstOf(other)).toBe(at(50).getTime())
    } finally {
      await db
        .update(workspaceModel)
        .set({ scheduledDeletionAt: null })
        .where(eq(workspaceModel.id, otherWorkspaceId))
    }
  })

  test("the stored marker keeps the microseconds of the earliest message exactly", async () => {
    const after = walkStart()
    const id = await newConversation([{ offset: 10, sender: "contact" }])
    await db.execute(
      sql`UPDATE "Message" SET "createdAt" = '2026-10-18T09:00:00.123456Z'::timestamptz WHERE "conversationId" = ${id}::bigint`,
    )

    await stepOf(after)

    const { rows } = await db.execute<{ marker: string }>(
      sql`SELECT to_char("firstCustomerMessageAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS marker FROM "Conversation" WHERE id = ${id}::bigint`,
    )
    expect(rows[0]?.marker).toBe("2026-10-18T09:00:00.123456Z")
  })

  test("a statement timeout fails the step (no silent skip) and the retry succeeds", async () => {
    const after = walkStart()
    const id = await newConversation([{ offset: 60, sender: "contact" }])

    // Another transaction holds the row, so the step's write waits and is
    // cancelled by its statement timeout.
    const { promise: held, resolve: release } = Promise.withResolvers<void>()
    const { promise: lockTaken, resolve: locked } =
      Promise.withResolvers<void>()
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM "Conversation" WHERE id = ${id}::bigint FOR UPDATE`,
      )
      locked()
      await held
    })
    await lockTaken
    try {
      await expect(
        stepOf(after, { statementTimeout: "300ms" }),
      ).rejects.toSatisfy(isStatementTimeoutError)
    } finally {
      release()
      await holder
    }
    expect(await firstOf(id)).toBeNull()

    const retry = await stepOf(after)
    expect(retry.changedCount).toBe(1)
    expect(await firstOf(id)).toBe(at(60).getTime())
  })

  test("a timeout on one workspace of a step writes nothing for the others: the whole step is one transaction", async () => {
    const after = walkStart()
    const own = await newConversation([{ offset: 10, sender: "contact" }])
    const other = await newConversation([{ offset: 20, sender: "contact" }], {
      workspace: otherWorkspaceId,
    })

    // Another transaction holds the second workspace's row, so the step's one
    // write waits on it and is cancelled by its timeout.
    const { promise: held, resolve: release } = Promise.withResolvers<void>()
    const { promise: lockTaken, resolve: locked } =
      Promise.withResolvers<void>()
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM "Conversation" WHERE id = ${other}::bigint FOR UPDATE`,
      )
      locked()
      await held
    })
    await lockTaken
    try {
      await expect(
        stepOf(after, { statementTimeout: "300ms" }),
      ).rejects.toSatisfy(isStatementTimeoutError)
    } finally {
      release()
      await holder
    }

    // The earlier workspace's row was not committed on its own.
    expect(await firstOf(own)).toBeNull()
    expect(await firstOf(other)).toBeNull()
    const retry = await stepOf(after)
    expect(retry.changedCount).toBe(2)
    expect(await firstOf(own)).toBe(at(10).getTime())
    expect(await firstOf(other)).toBe(at(20).getTime())
  })

  test("a rerun locks only the rows that change: a row already at its earliest time never blocks it", async () => {
    const after = walkStart()
    const settled = await newConversation([{ offset: 30, sender: "contact" }], {
      first: at(30),
    })
    const fresh = await newConversation([{ offset: 40, sender: "contact" }])

    const { promise: held, resolve: release } = Promise.withResolvers<void>()
    const { promise: lockTaken, resolve: locked } =
      Promise.withResolvers<void>()
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM "Conversation" WHERE id = ${settled}::bigint FOR UPDATE`,
      )
      locked()
      await held
    })
    await lockTaken
    try {
      const step = await stepOf(after, { statementTimeout: "2s" })
      expect(step.changedCount).toBe(1)
    } finally {
      release()
      await holder
    }
    expect(await firstOf(fresh)).toBe(at(40).getTime())
  })

  test("a small limit resumes after the last candidate: nothing is skipped and the run ends only at the end of the range", async () => {
    const after = walkStart()
    const ids: string[] = []
    for (let n = 0; n < 7; n += 1) {
      ids.push(await newConversation([{ offset: 100 + n, sender: "contact" }]))
    }

    const steps = await runToEnd(after, { limit: 3, scanWindowRows: 4 })

    for (const [n, id] of ids.entries()) {
      expect(await firstOf(id)).toBe(at(100 + n).getTime())
    }
    expect(steps.at(-1)?.done).toBe(true)
    expect(steps.slice(0, -1).every((step) => !step.done)).toBe(true)
    expect(steps.reduce((sum, step) => sum + step.candidateCount, 0)).toBe(7)
    // A full step stops on its last candidate.
    expect(steps[0]?.lastConversationId).toBe(ids[2])
  })

  test("a long id range with few unmarked rows is walked in bounded scan windows, marked rows read but never rewritten", async () => {
    // Its own stretch of the id range (02:00 to 06:00 on the same day, below
    // every other fixture), with its own window, so the count is exact.
    const sparseWindow = new Date("2004-03-01T06:00:00.000Z")
    const minted = (hours: number) =>
      new Date(
        new Date("2004-03-01T02:00:00.000Z").getTime() + hours * 3_600_000,
      )
    const start = (BigInt(minIdAtOrAfter(minted(0))) - 1n).toString()
    const fixture = (hours: number, first: Date | undefined, offset: number) =>
      newConversation([{ time: first ?? at(offset), sender: "contact" }], {
        createdAt: minted(hours),
        first,
        idMintedAt: minted(hours),
      })
    // 30 rows already marked at their message time (candidates that change
    // nothing) with an unmarked one at each end and one in the middle.
    const sparse = await fixture(0, undefined, 11)
    for (let n = 0; n < 30; n += 1) {
      await fixture(0.1 + n / 10, minted(0.1 + n / 10 + 0.001), 0)
    }
    const middle = await fixture(1.7, undefined, 12)
    const last = await fixture(3.9, undefined, 13)

    const steps = await runToEnd(start, {
      runStart: sparseWindow,
      scanWindowRows: 4,
      maxWindows: 2,
    })

    expect(await firstOf(sparse)).toBe(at(11).getTime())
    expect(await firstOf(middle)).toBe(at(12).getTime())
    expect(await firstOf(last)).toBe(at(13).getTime())
    // Every step is bounded: at most two windows of four rows, so 33 rows
    // take several steps, never one scan of the range.
    expect(steps.every((step) => step.windowCount <= 2)).toBe(true)
    expect(steps.length).toBeGreaterThan(3)
    // All 33 rows are candidates; only the three unmarked ones change.
    expect(steps.reduce((sum, step) => sum + step.candidateCount, 0)).toBe(33)
    expect(steps.reduce((sum, step) => sum + step.changedCount, 0)).toBe(3)
  })
})
