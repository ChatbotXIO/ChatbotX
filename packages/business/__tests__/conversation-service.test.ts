import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  chatQueueAdd,
  clearOrigins,
  conversationFindFirst,
  createMessageRepository,
  emit,
  emitConversationAssigned,
  emitConversationUnassigned,
  execute,
  findByWorkspaceIdAndUserId,
  findLastByConversation,
  inboxTeamExists,
  invalidateCacheByTags,
  invalidateTracking,
  originApply,
  originDecide,
  queueWorkspaceRealtimeEvent,
  returning,
  selectForUpdate,
  selectWhere,
  set,
  transaction,
  update,
  updateTracking,
  webTouchRecord,
  where,
} = vi.hoisted(() => {
  const returning = vi.fn().mockResolvedValue([])
  const where = vi.fn(() => ({ returning }))
  const set = vi.fn(() => ({ where }))
  const update = vi.fn(() => ({ set }))
  const selectForUpdate = vi.fn()
  const execute = vi.fn().mockResolvedValue({ rows: [] })
  return {
    queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
    chatQueueAdd: vi.fn().mockResolvedValue(undefined),
    clearOrigins: vi.fn().mockResolvedValue(true),
    conversationFindFirst: vi.fn(),
    createMessageRepository: vi.fn(),
    emit: vi.fn(),
    emitConversationAssigned: vi.fn().mockResolvedValue(undefined),
    emitConversationUnassigned: vi.fn().mockResolvedValue(undefined),
    execute,
    findByWorkspaceIdAndUserId: vi.fn(),
    findLastByConversation: vi.fn(),
    inboxTeamExists: vi.fn(),
    invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
    invalidateTracking: vi.fn().mockResolvedValue(undefined),
    originApply: vi.fn().mockResolvedValue(undefined),
    originDecide: vi.fn().mockResolvedValue(null),
    returning,
    selectForUpdate,
    selectWhere: vi.fn(),
    set,
    transaction: vi.fn().mockImplementation(
      (
        fn: (tx: {
          select: () => {
            from: () => { where: () => { for: typeof selectForUpdate } }
          }
          update: typeof update
          execute: typeof execute
          transaction: (run: (client: unknown) => unknown) => unknown
        }) => unknown,
      ) =>
        fn({
          select: () => ({
            from: () => ({
              where: () => ({ for: selectForUpdate }),
            }),
          }),
          update,
          execute,
          transaction: (run: (client: unknown) => unknown) =>
            run({ tag: "savepoint" }),
        }),
    ),
    update,
    updateTracking: vi
      .fn()
      .mockResolvedValue({ cacheTags: ["contacts:contact-1:contact-inboxes"] }),
    webTouchRecord: vi.fn().mockResolvedValue(undefined),
    where,
  }
})

const { enqueueContactOrdersRecount } = vi.hoisted(() => ({
  enqueueContactOrdersRecount: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../src/ads-attribution/recount-enqueue", () => ({
  enqueueContactOrdersRecountForTouches: enqueueContactOrdersRecount,
}))

vi.mock("../src/contact-activity/service", () => ({
  contactActivityService: { clearActivityTypeForContacts: clearOrigins },
}))

vi.mock("../src/contact-activity/origin", () => ({
  contactOriginService: { apply: originApply, decide: originDecide },
}))

vi.mock("../src/contact-activity/web-touch", () => ({
  webTouchService: { record: webTouchRecord },
}))

vi.mock("@chatbotx.io/database/client", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@chatbotx.io/database/client")>()
  return {
    ...original,
    db: {
      transaction,
      update,
      execute,
      query: {
        conversationModel: { findFirst: conversationFindFirst },
      },
      select: vi.fn(() => ({
        from: (table: unknown) => ({
          where: (condition: unknown) => {
            selectWhere(condition)
            return {
              getSQL: () =>
                original.sql`select 1 from ${table} where ${condition}`,
            }
          },
        }),
      })),
    },
  }
})
vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@chatbotx.io/database/repositories")>()
  return { ...original, createMessageRepository }
})
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...original,
    chatQueue: { add: chatQueueAdd },
    notificationQueue: { addBulk: chatQueueAdd },
  }
})
vi.mock("../src/response-sla/service", () => ({
  responseSlaService: {
    // No policy: the statement just runs on the given client.
    trackWindow: async (
      props: { tx?: unknown },
      run: (client: unknown) => Promise<unknown>,
    ) => run(props.tx ?? (await import("@chatbotx.io/database/client")).db),
  },
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: {
    invalidateTracking,
    recordOutboundMessageCreated: vi.fn().mockResolvedValue(null),
    updateTracking,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags,
  withCache: vi.fn((_key: string, fn: () => unknown) => fn()),
  createRedisConnection: vi.fn(() => ({ on: vi.fn() })),
}))

vi.mock("../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent,
}))

vi.mock("@chatbotx.io/event-bus", () => ({ emit }))

vi.mock("@chatbotx.io/events", () => ({
  emitConversationArchived: vi.fn(),
  emitConversationAssigned,
  emitConversationFollowUp: vi.fn(),
  emitConversationTransferredToBot: vi.fn(),
  emitConversationTransferredToHuman: vi.fn(),
  emitConversationUnassigned,
}))

vi.mock("../src/enterprise/inbox-team/service", () => ({
  inboxTeamService: { exists: inboxTeamExists },
}))

vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: { findByWorkspaceIdAndUserId },
}))

// `conversationService` now imports `contactService` (for the location write
// inside `recordInboundActivity`), which pulls the analytics package into the
// import chain; its MAC tracking service reads `bloomFilter` off
// `@chatbotx.io/redis` at module scope. Stub analytics rather than partially
// mocking redis — matches the contact-service tests' convention.
vi.mock("@chatbotx.io/analytics", () => ({
  macAnalyticsService: {},
}))

const { conversationAssigneeId, conversationService } = await import(
  "../src/conversation/service"
)
const { humanReplyWindowSet, reopenIfUnansweredSince } = await import(
  "../src/conversation/human-reply-window"
)

/**
 * Shared recursive, WeakSet-guarded traversal of a Drizzle SQL object tree.
 * Calls `visit(node)` for every reached node — primitives and `Date`
 * instances included (neither is added to `seen` or recursed into, mirroring
 * how Drizzle's own leaf values behave) — then recurses into arrays/object
 * properties unless `visit` returns `true` to prune that subtree. Each
 * `collectSql*` helper below is a thin wrapper supplying its own `visit`
 * predicate; none of their extraction semantics changed.
 */
function walkSqlNode(
  node: unknown,
  visit: (node: unknown) => boolean | undefined,
  seen: WeakSet<object> = new WeakSet(),
): void {
  if (node === null || node === undefined) {
    return
  }
  if (node instanceof Date || typeof node !== "object") {
    visit(node)
    return
  }
  if (seen.has(node)) {
    return
  }
  seen.add(node)
  if (visit(node)) {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkSqlNode(item, visit, seen)
    }
    return
  }
  for (const val of Object.values(node as Record<string, unknown>)) {
    walkSqlNode(val, visit, seen)
  }
}

// Recursively collect bound parameter values from a Drizzle SQL object.
// Drizzle stores user-supplied values as { value: T } nodes inside queryChunks.
function collectSqlValues(
  node: unknown,
  seen = new WeakSet(),
  out: unknown[] = [],
): unknown[] {
  walkSqlNode(
    node,
    (n) => {
      if (n === null || typeof n !== "object" || Array.isArray(n)) {
        return
      }
      const obj = n as Record<string, unknown>
      if (
        "value" in obj &&
        obj.value !== null &&
        (obj.value instanceof Date || typeof obj.value !== "object")
      ) {
        out.push(obj.value)
      }
    },
    seen,
  )
  return out
}

// Recursively collect literal SQL text from a Drizzle SQL object's
// StringChunks (`{ value: string[] }` nodes), joined in traversal order.
function collectSqlText(
  node: unknown,
  seen = new WeakSet(),
  out: string[] = [],
): string {
  walkSqlNode(
    node,
    (n) => {
      if (n === null || typeof n !== "object" || Array.isArray(n)) {
        return
      }
      const obj = n as Record<string, unknown>
      if (
        n.constructor?.name === "StringChunk" &&
        typeof obj.value === "string"
      ) {
        out.push(obj.value)
      }
    },
    seen,
  )
  return out.join("")
}

// `collectSqlValues` above only finds values Drizzle wraps as `{ value }`
// nodes (e.g. via `eq()`/`Param`). Raw ``sql`...${x}...``` template literals
// (used by `bulkAdvanceActivityAndAiContextMarker`) embed interpolated values
// directly in `queryChunks`, skipping only the literal-text `StringChunk`
// nodes. This walks those raw params instead.
function collectSqlParams(
  node: unknown,
  seen = new WeakSet(),
  out: unknown[] = [],
): unknown[] {
  walkSqlNode(
    node,
    (n) => {
      if (n instanceof Date || (n !== null && typeof n !== "object")) {
        out.push(n)
        return true
      }
      const ctorName = (n as { constructor?: { name?: string } }).constructor
        ?.name
      if (ctorName === "StringChunk") {
        return true
      }
      return false
    },
    seen,
  )
  return out
}

describe("conversationService.updateAIContextLastMessageId", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("updates with workspace scope and invalidates conversation cache tags", async () => {
    await conversationService.updateAIContextLastMessageId({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      messageId: "10",
    })

    expect(set).toHaveBeenCalledWith({ aiContextLastMessageId: "10" })
    expect(where).toHaveBeenCalledTimes(1)

    const whereValues = collectSqlValues(where.mock.calls[0][0])
    expect(whereValues).toContain("conv-1")
    expect(whereValues).toContain("ws-1")

    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
    ])
  })

  test("scopes the null messageId update to the correct workspace", async () => {
    await conversationService.updateAIContextLastMessageId({
      workspaceId: "ws-2",
      conversationId: "conv-2",
      messageId: null,
    })

    expect(set).toHaveBeenCalledWith({ aiContextLastMessageId: null })

    const whereValues = collectSqlValues(where.mock.calls[0][0])
    expect(whereValues).toContain("conv-2")
    expect(whereValues).toContain("ws-2")
  })
})

describe("conversationService.bulkAdvanceActivityAndAiContextMarker", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("is a no-op (no query, no invalidation) when rows is empty", async () => {
    await conversationService.bulkAdvanceActivityAndAiContextMarker({
      workspaceId: "ws-1",
      rows: [],
    })

    expect(execute).not.toHaveBeenCalled()
    expect(invalidateCacheByTags).not.toHaveBeenCalled()
  })

  test("issues exactly ONE advance-only, NULL-guarded UPDATE for the whole bulk", async () => {
    const newestMessageAt = new Date("2026-07-01T00:00:00.000Z")
    await conversationService.bulkAdvanceActivityAndAiContextMarker({
      workspaceId: "ws-1",
      rows: [
        {
          conversationId: "conv-1",
          newestMessageAt,
          aiMarkerMessageId: "100000000000001",
          firstCustomerMessageAt: null,
        },
        {
          // A row can carry only a marker — dates null, marker set.
          conversationId: "conv-2",
          newestMessageAt: null,
          aiMarkerMessageId: "200000000000002",
          firstCustomerMessageAt: null,
        },
      ],
    })

    expect(execute).toHaveBeenCalledTimes(1)
    const sqlArg = execute.mock.calls[0][0]
    const sqlText = collectSqlText(sqlArg)

    // Advance-only CASE expressions guard both columns.
    expect(sqlText).toContain('"lastActivityAt"')
    expect(sqlText).toContain('"aiContextLastMessageId"')
    expect(sqlText).toContain("u.ts IS NOT NULL")
    expect(sqlText).toContain("u.marker IS NOT NULL")

    const params = collectSqlParams(sqlArg)
    expect(params).toContain("conv-1")
    expect(params).toContain("conv-2")
    expect(params).toContain("100000000000001")
    expect(params).toContain("200000000000002")
    expect(params).toContainEqual(newestMessageAt)
  })

  test("clears the origin of the DMs whose first message just turned out earlier, in the same transaction", async () => {
    execute.mockResolvedValueOnce({
      rows: [
        { contactId: "c1", originSuperseded: true },
        { contactId: "c2", originSuperseded: false },
        { contactId: "c3", originSuperseded: null },
      ],
    })

    await conversationService.bulkAdvanceActivityAndAiContextMarker({
      workspaceId: "ws-1",
      rows: ["conv-1", "conv-2", "conv-3"].map((conversationId) => ({
        conversationId,
        newestMessageAt: null,
        aiMarkerMessageId: null,
        firstCustomerMessageAt: new Date("2026-07-01T00:00:00.000Z"),
      })),
    })

    expect(transaction).toHaveBeenCalledTimes(1)
    expect(clearOrigins).toHaveBeenCalledTimes(1)
    expect(clearOrigins).toHaveBeenCalledWith({
      activityType: "originatedFrom",
      contactIds: ["c1"],
      ignoreWritesSwitch: true,
      tx: expect.anything(),
      workspaceId: "ws-1",
    })
    const sqlText = collectSqlText(execute.mock.calls[0][0])
    expect(sqlText).toContain("FOR NO KEY UPDATE")
    expect(sqlText).toContain('"sourceId" IS NULL')
    expect(sqlText).toContain('"priorFirst" IS NOT NULL')
  })

  test("clears nothing when no row superseded an origin, and a failed clear fails the batch", async () => {
    await conversationService.bulkAdvanceActivityAndAiContextMarker({
      workspaceId: "ws-1",
      rows: [
        {
          conversationId: "conv-1",
          newestMessageAt: null,
          aiMarkerMessageId: null,
          firstCustomerMessageAt: new Date("2026-07-01T00:00:00.000Z"),
        },
      ],
    })
    expect(clearOrigins).not.toHaveBeenCalled()

    execute.mockResolvedValueOnce({
      rows: [{ contactId: "c1", originSuperseded: true }],
    })
    clearOrigins.mockRejectedValueOnce(new Error("boom"))
    await expect(
      conversationService.bulkAdvanceActivityAndAiContextMarker({
        workspaceId: "ws-1",
        rows: [
          {
            conversationId: "conv-1",
            newestMessageAt: null,
            aiMarkerMessageId: null,
            firstCustomerMessageAt: new Date("2026-07-01T00:00:00.000Z"),
          },
        ],
      }),
    ).rejects.toThrow("boom")
  })

  test("invalidates conversation cache tags for every affected conversation id", async () => {
    await conversationService.bulkAdvanceActivityAndAiContextMarker({
      workspaceId: "ws-1",
      rows: [
        {
          conversationId: "conv-1",
          newestMessageAt: new Date("2026-07-01T00:00:00.000Z"),
          aiMarkerMessageId: "100000000000001",
          firstCustomerMessageAt: null,
        },
        {
          conversationId: "conv-2",
          newestMessageAt: null,
          aiMarkerMessageId: null,
          firstCustomerMessageAt: null,
        },
      ],
    })

    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
      "conversations:conv-2",
    ])
  })
})

describe("conversationService.markReadByContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    updateTracking.mockResolvedValue({
      cacheTags: ["contacts:contact-1:contact-inboxes"],
    })
  })

  test("updates read timestamps, invalidates contact-inbox tracking, and invalidates conversation cache", async () => {
    const seenAt = new Date("2026-07-14T00:00:00.000Z")

    await conversationService.markReadByContact({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      seenAt,
    })

    expect(transaction).toHaveBeenCalledTimes(1)
    // ContactInbox before Conversation, like every message activity write
    // (the opposite order deadlocks; see contact-read-inbound-lock-order-db).
    expect(updateTracking.mock.invocationCallOrder[0]).toBeLessThan(
      update.mock.invocationCallOrder[0],
    )
    // Advance-only: an older receipt finishing last must not move the mark back.
    const readMark = set.mock.calls[0][0].contactLastReadAt
    expect(collectSqlText(readMark)).toContain("GREATEST(")
    expect(collectSqlParams(readMark)).toContain(seenAt)

    const whereValues = collectSqlValues(where.mock.calls[0][0])
    expect(whereValues).toContain("conv-1")
    expect(whereValues).toContain("ws-1")

    expect(updateTracking).toHaveBeenCalledWith({
      tx: expect.objectContaining({ update }),
      contactInboxId: "ci-1",
      contactId: "contact-1",
      workspaceId: "ws-1",
      data: { contactLastReadAt: seenAt },
    })
    expect(invalidateTracking).toHaveBeenCalledWith({
      cacheTags: ["contacts:contact-1:contact-inboxes"],
    })
    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
    ])
  })

  test("skips contact-inbox invalidation when tracking update returns null but still invalidates conversation cache", async () => {
    const seenAt = new Date("2026-07-14T00:00:00.000Z")
    updateTracking.mockResolvedValueOnce(null)

    await conversationService.markReadByContact({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      seenAt,
    })

    expect(invalidateTracking).not.toHaveBeenCalled()
    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
    ])
  })
})

describe("conversationService.updateReadStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("routes the updated read timestamp to the assigned user and team", async () => {
    const agentLastReadAt = new Date("2026-09-23T12:00:00.000Z")
    returning.mockResolvedValueOnce([
      { assignedInboxTeamId: "team-1", assignedUserId: "user-1" },
    ])

    await conversationService.updateReadStatus({
      workspaceId: "ws-1",
      id: "conv-1",
      agentLastReadAt,
    })

    expect(queueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "conversationUpdated",
      data: {
        conversationIds: ["conv-1"],
        changes: { agentLastReadAt: agentLastReadAt.toISOString() },
      },
      route: { assignedTeamIds: ["team-1"], assignedUserIds: ["user-1"] },
    })
  })

  test("defers cache invalidation and realtime publication until the transaction commits", async () => {
    const agentLastReadAt = new Date("2026-09-23T12:00:00.000Z")
    returning.mockResolvedValueOnce([
      { assignedInboxTeamId: "team-1", assignedUserId: "user-1" },
    ])
    let afterCommit: (() => Promise<void>) | undefined

    await conversationService.updateReadStatus({
      workspaceId: "ws-1",
      id: "conv-1",
      agentLastReadAt,
      tx: { update } as never,
      afterCommit: (callback) => {
        afterCommit = callback
      },
    })

    expect(afterCommit).toBeDefined()
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
    await afterCommit?.()
    expect(queueWorkspaceRealtimeEvent).toHaveBeenCalledTimes(1)
  })
})

describe("conversationService.markReadBySkippedPost", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    returning.mockResolvedValue([])
    createMessageRepository.mockResolvedValue({ findLastByConversation })
  })

  test("advances the read time to the comment's own time with no inbox-preference condition", async () => {
    const readAt = new Date("2026-11-22T10:00:00.000Z")
    returning.mockResolvedValueOnce([
      { assignedInboxTeamId: null, assignedUserId: null, id: "conv-1" },
    ])

    await expect(
      conversationService.markReadBySkippedPost({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        readAt,
      }),
    ).resolves.toBe(true)

    expect(set).toHaveBeenCalledWith({ agentLastReadAt: readAt })
    const whereExpression = where.mock.calls[0][0]
    const whereValues = collectSqlValues(whereExpression)
    const whereSqlText = collectSqlText(whereExpression).toLowerCase()
    expect(whereValues).toContain("conv-1")
    expect(whereValues).toContain("ws-1")
    expect(whereValues).toContain(readAt)
    expect(whereSqlText).toContain(" < ")
    expect(whereSqlText).toContain("is null")
    expect(whereSqlText).not.toContain("exists")
    expect(invalidateCacheByTags).toHaveBeenCalled()
    expect(queueWorkspaceRealtimeEvent).toHaveBeenCalledTimes(1)
  })

  test("a comment older than the current read changes nothing", async () => {
    await expect(
      conversationService.markReadBySkippedPost({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        readAt: new Date("2026-11-22T10:00:00.000Z"),
      }),
    ).resolves.toBe(false)

    expect(invalidateCacheByTags).not.toHaveBeenCalled()
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })
})

describe("conversationService.markReadByOutbound", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    returning.mockResolvedValue([])
    createMessageRepository.mockResolvedValue({ findLastByConversation })
  })

  test("advances an older read timestamp, invalidates, and routes the realtime update to the assignee", async () => {
    const readAt = new Date("2026-09-23T12:00:00.000Z")
    returning.mockResolvedValueOnce([
      {
        assignedInboxTeamId: "team-1",
        assignedUserId: "user-1",
        id: "conv-1",
      },
    ])

    await expect(
      conversationService.markReadByOutbound({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        inboxId: "inbox-1",
        readAt,
      }),
    ).resolves.toBe(true)

    expect(set).toHaveBeenCalledWith({ agentLastReadAt: readAt })
    expect(returning).toHaveBeenCalledWith({
      assignedInboxTeamId: expect.anything(),
      assignedUserId: expect.anything(),
      id: expect.anything(),
    })

    const whereExpression = where.mock.calls[0][0]
    const whereValues = collectSqlValues(whereExpression)
    const inboxWhereValues = collectSqlValues(selectWhere.mock.calls[0][0])
    const whereSqlText = collectSqlText(whereExpression).toLowerCase()
    expect(whereValues).toContain("conv-1")
    expect(whereValues).toContain("ws-1")
    expect(whereValues).toContain(readAt)
    expect(inboxWhereValues).toContain("inbox-1")
    expect(inboxWhereValues).toContain("ws-1")
    expect(inboxWhereValues).toContain(true)
    expect(whereSqlText).toContain(" < ")
    expect(whereSqlText).not.toContain(" >= ")
    expect(whereSqlText).toContain("is null")
    expect(whereSqlText).toContain("exists")

    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
    ])
    expect(queueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "conversationUpdated",
      data: {
        conversationIds: ["conv-1"],
        changes: { agentLastReadAt: readAt.toISOString() },
      },
      route: { assignedTeamIds: ["team-1"], assignedUserIds: ["user-1"] },
    })
  })

  test("updates bulk outbound read state without a realtime event", async () => {
    const readAt = new Date("2026-09-23T12:00:00.000Z")
    returning.mockResolvedValueOnce([{ id: "conv-1" }])

    await expect(
      conversationService.markReadByOutbound({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        inboxId: "inbox-1",
        readAt,
        silent: true,
      }),
    ).resolves.toBe(true)

    expect(set).toHaveBeenCalledWith({ agentLastReadAt: readAt })
    expect(invalidateCacheByTags).toHaveBeenCalled()
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("leaves a newer read timestamp alone without invalidating or broadcasting", async () => {
    const readAt = new Date("2026-09-23T12:00:00.000Z")

    await expect(
      conversationService.markReadByOutbound({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        inboxId: "inbox-1",
        readAt,
      }),
    ).resolves.toBe(false)

    const whereExpression = where.mock.calls[0][0]
    expect(collectSqlValues(whereExpression)).toContain(readAt)
    expect(collectSqlText(whereExpression)).toContain(" < ")
    expect(invalidateCacheByTags).not.toHaveBeenCalled()
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("a delivery confirmed after a manual mark-unread re-reads up to the reply", async () => {
    const manualUnreadAt = new Date("2026-09-23T11:00:00.000Z")
    const deliveredReplyAt = new Date("2026-09-23T12:00:00.000Z")
    conversationFindFirst.mockResolvedValue({
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: deliveredReplyAt,
      createdAt: new Date("2026-09-22T12:00:00.000Z"),
    })
    findLastByConversation.mockResolvedValue([
      { createdAt: deliveredReplyAt },
      { createdAt: manualUnreadAt },
    ])
    returning.mockResolvedValueOnce([{ id: "conv-1" }])

    await conversationService.markUnread({
      workspaceId: "ws-1",
      id: "conv-1",
    })
    await conversationService.markReadByOutbound({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: deliveredReplyAt,
    })

    expect(set).toHaveBeenNthCalledWith(1, {
      agentLastReadAt: manualUnreadAt,
    })
    expect(set).toHaveBeenNthCalledWith(2, {
      agentLastReadAt: deliveredReplyAt,
    })

    const outboundWhereExpression = where.mock.calls[1][0]
    expect(collectSqlText(outboundWhereExpression)).toContain(" < ")
    expect(collectSqlValues(outboundWhereExpression)).toContain(
      deliveredReplyAt,
    )
  })

  test("a manual mark-unread issued after the delivery keeps its older value", async () => {
    const manualUnreadAt = new Date("2026-09-23T11:00:00.000Z")
    const deliveredReplyAt = new Date("2026-09-23T12:00:00.000Z")
    returning.mockResolvedValueOnce([{ id: "conv-1" }])
    conversationFindFirst.mockResolvedValue({
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: deliveredReplyAt,
      createdAt: new Date("2026-09-22T12:00:00.000Z"),
    })
    findLastByConversation.mockResolvedValue([
      { createdAt: deliveredReplyAt },
      { createdAt: manualUnreadAt },
    ])

    await conversationService.markReadByOutbound({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      inboxId: "inbox-1",
      readAt: deliveredReplyAt,
    })
    await conversationService.markUnread({
      workspaceId: "ws-1",
      id: "conv-1",
    })

    expect(set).toHaveBeenLastCalledWith({
      agentLastReadAt: manualUnreadAt,
    })
  })

  // With a single incoming message, anchoring the cursor on that message would
  // make `lastActivityAt > agentLastReadAt` false and leave the row read.
  // The only value that keeps it unread is "never read".
  test("markUnread on a conversation with one incoming message clears the read cursor", async () => {
    const onlyMessageAt = new Date("2026-09-23T11:00:00.000Z")
    conversationFindFirst.mockResolvedValue({
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: onlyMessageAt,
      createdAt: new Date("2026-09-22T12:00:00.000Z"),
    })
    findLastByConversation.mockResolvedValue([{ createdAt: onlyMessageAt }])

    const result = await conversationService.markUnread({
      workspaceId: "ws-1",
      id: "conv-1",
    })

    expect(result).toEqual({ agentLastReadAt: null })
    expect(set).toHaveBeenLastCalledWith({ agentLastReadAt: null })
  })
})

describe("conversationService.recordInboundActivity contactRepliedAt", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  const baseProps = {
    workspaceId: "ws-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    contactId: "contact-1",
    tracking: {},
  }

  test("writes contactRepliedAt as an advance-only GREATEST expression", async () => {
    const at = new Date("2026-09-24T10:00:00.000Z")

    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      contactRepliedAt: at,
    })

    const setArg = set.mock.calls[0][0] as {
      lastActivityAt: unknown
      contactRepliedAt: unknown
    }
    const lastActivitySql = collectSqlText(setArg.lastActivityAt)
    const contactRepliedSql = collectSqlText(setArg.contactRepliedAt)

    expect(lastActivitySql).toContain("GREATEST")
    expect(contactRepliedSql).toContain("GREATEST")
    expect(collectSqlParams(setArg.lastActivityAt)).toContainEqual(at)
    expect(collectSqlParams(setArg.contactRepliedAt)).toContainEqual(at)
  })

  test("reads the conversation's current archivedAt back from the activity UPDATE", async () => {
    const at = new Date("2026-09-24T10:00:00.000Z")
    const archivedAt = new Date("2026-09-24T09:59:00.000Z")
    returning.mockResolvedValueOnce([{ archivedAt }])

    const result = await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      contactRepliedAt: at,
    })

    expect(returning).toHaveBeenCalledWith({
      archivedAt: expect.anything(),
    })
    expect(result.archivedAt).toEqual(archivedAt)
  })

  test("keys the referral's ad touch by the carrying message and its time", async () => {
    const at = new Date("2026-09-24T10:00:00.000Z")

    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      referralEventKey: "mid-1",
    })

    expect(updateTracking).toHaveBeenCalledWith(
      expect.objectContaining({
        referralOccurrence: { occurredAt: at, eventKey: "mid-1" },
      }),
    )
  })

  test("sends no ad touch occurrence without a message key", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at: new Date("2026-09-24T10:00:00.000Z"),
    })

    expect(updateTracking).toHaveBeenCalledWith(
      expect.objectContaining({ referralOccurrence: undefined }),
    )
  })

  test("records the web touches in the activity transaction, at the message time", async () => {
    const at = new Date("2026-09-24T10:00:00.000Z")
    const webTouches = [{ referenceId: "9", referenceType: "webPage" as const }]

    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      webTouches,
    })

    expect(webTouchRecord).toHaveBeenCalledWith({
      contactId: "contact-1",
      occurredAt: at,
      references: webTouches,
      tx: expect.objectContaining({ update }),
      workspaceId: "ws-1",
    })
  })

  test("writes no web touch when there are none", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at: new Date("2026-09-24T10:00:00.000Z"),
      webTouches: [],
    })

    expect(webTouchRecord).not.toHaveBeenCalled()
  })

  describe("contact origin", () => {
    const at = new Date("2026-09-24T10:00:00.000Z")
    const conversation = { firstCustomerMessageAt: null, sourceId: null }
    const adActivity = [
      {
        activityType: "adClicked" as const,
        contactId: "contact-1",
        occurredAt: at,
        referenceId: "77",
        referenceType: "ad" as const,
      },
    ]
    const webTouches = [{ referenceId: "9", referenceType: "webPage" as const }]

    test("decides before the statement that moves firstCustomerMessageAt, then writes the ad and page touches of the message", async () => {
      originDecide.mockResolvedValueOnce("replace")
      updateTracking.mockImplementationOnce(
        (props: { onAdActivity?: (entries: typeof adActivity) => void }) => {
          props.onAdActivity?.(adActivity)
          return Promise.resolve(null)
        },
      )

      await conversationService.recordInboundActivity({
        ...baseProps,
        at,
        contactRepliedAt: at,
        origin: { conversation, webTouches },
      })

      expect(originDecide).toHaveBeenCalledWith({
        at,
        conversation,
        conversationId: "conv-1",
        tx: expect.objectContaining({ update }),
        workspaceId: "ws-1",
      })
      expect(originApply).toHaveBeenCalledWith({
        adActivity,
        at,
        contactId: "contact-1",
        mode: "replace",
        tx: expect.objectContaining({ update }),
        webTouches,
        workspaceId: "ws-1",
      })
      expect(originDecide.mock.invocationCallOrder[0]).toBeLessThan(
        update.mock.invocationCallOrder[0],
      )
    })

    test("a message that stored an ad touch queues the contact's orders recount after the commit", async () => {
      updateTracking.mockImplementationOnce(
        (props: { onAdActivity?: (entries: typeof adActivity) => void }) => {
          props.onAdActivity?.(adActivity)
          return Promise.resolve(null)
        },
      )

      await conversationService.recordInboundActivity({ ...baseProps, at })

      expect(enqueueContactOrdersRecount).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactId: "contact-1",
        touches: adActivity,
      })
      expect(
        enqueueContactOrdersRecount.mock.invocationCallOrder[0],
      ).toBeGreaterThan(update.mock.invocationCallOrder[0])
    })

    test("a message without an ad touch queues no orders recount", async () => {
      await conversationService.recordInboundActivity({ ...baseProps, at })

      expect(enqueueContactOrdersRecount).not.toHaveBeenCalled()
    })

    test("a rolled back write queues no orders recount", async () => {
      updateTracking.mockImplementationOnce(
        (props: { onAdActivity?: (entries: typeof adActivity) => void }) => {
          props.onAdActivity?.(adActivity)
          return Promise.resolve(null)
        },
      )
      returning.mockRejectedValueOnce(new Error("update failed"))

      await expect(
        conversationService.recordInboundActivity({ ...baseProps, at }),
      ).rejects.toThrow("update failed")
      expect(enqueueContactOrdersRecount).not.toHaveBeenCalled()
    })

    test("writes nothing when the message does not change the origin", async () => {
      originDecide.mockResolvedValueOnce(null)

      await conversationService.recordInboundActivity({
        ...baseProps,
        at,
        contactRepliedAt: at,
        origin: { conversation },
      })

      expect(originApply).not.toHaveBeenCalled()
    })

    test("a message that is not contact-authored never reaches the origin", async () => {
      await conversationService.recordInboundActivity({
        ...baseProps,
        at,
        isExternalHumanEcho: true,
        origin: { conversation },
      })

      expect(originDecide).not.toHaveBeenCalled()
      expect(originApply).not.toHaveBeenCalled()
    })
  })

  test("advances lastActivityAt without touching contactRepliedAt when omitted", async () => {
    const at = new Date("2026-09-24T10:00:00.000Z")

    await conversationService.recordInboundActivity({ ...baseProps, at })

    const setArg = set.mock.calls[0][0] as {
      lastActivityAt: unknown
      contactRepliedAt?: unknown
    }
    expect(collectSqlText(setArg.lastActivityAt)).toContain("GREATEST")
    expect(collectSqlParams(setArg.lastActivityAt)).toContainEqual(at)
    expect(setArg).not.toHaveProperty("contactRepliedAt")
  })
})

describe("conversationService outbound activity bump", () => {
  const baseProps = {
    workspaceId: "ws-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    contactId: "contact-1",
    at: new Date("2026-09-01T00:00:00.000Z"),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("advances lastActivityAt with a GREATEST guard by default", async () => {
    await conversationService.recordOutboundMessageActivity(baseProps)

    const setArg = set.mock.calls[0][0] as { lastActivityAt: unknown }
    expect(collectSqlText(setArg.lastActivityAt)).toContain("GREATEST")
    expect(collectSqlParams(setArg.lastActivityAt)).toContainEqual(baseProps.at)
  })

  test("advances lastActivityAt for a proactive message that keeps the waiting window open", async () => {
    await conversationService.recordOutboundMessageActivity({
      ...baseProps,
      closeHumanReplyWindow: false,
    })

    const setArg = set.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(setArg)).toEqual(["lastActivityAt"])
    expect(collectSqlText(setArg.lastActivityAt)).toContain("GREATEST")
    expect(collectSqlParams(setArg.lastActivityAt)).toContainEqual(baseProps.at)
  })

  test("advances lastActivityAt with the flow-step state for a proactive flow step", async () => {
    await conversationService.recordOutboundFlowStep({
      ...baseProps,
      closeHumanReplyWindow: false,
      lastStep: "step-1",
      currentStep: "step-2",
    })

    const setArg = set.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(setArg).sort()).toEqual([
      "currentStep",
      "lastActivityAt",
      "lastStep",
    ])
    expect(setArg).toMatchObject({ currentStep: "step-2", lastStep: "step-1" })
    expect(collectSqlParams(setArg.lastActivityAt)).toContainEqual(baseProps.at)
  })
})

describe("human-reply-window SQL fragments", () => {
  const at = new Date("2026-10-18T09:00:00.000Z")

  test("open is direct-conversation-only, stale-event guarded and keeps the earliest start", () => {
    const set = humanReplyWindowSet({ open: at })

    const text = collectSqlText(set.awaitingHumanReplySince)
    expect(text).toContain(`"sourceId" IS NULL`)
    expect(text).toContain("LIKE 'email:%'")
    expect(text).toContain("LEAST(COALESCE")
    expect(text).not.toContain("botEnabled")
    expect(collectSqlParams(set.awaitingHumanReplySince)).toContain(
      at.toISOString(),
    )
    expect(set.awaitingHumanReplyClosedAt).toBeUndefined()
  })

  test.each([
    "externalHuman",
    "archive",
  ] as const)("close by %s is direct-conversation-only and ignores botEnabled", (actor) => {
    const set = humanReplyWindowSet({ close: at, actor })

    for (const fragment of [
      set.awaitingHumanReplySince,
      set.awaitingHumanReplyClosedAt,
    ]) {
      const text = collectSqlText(fragment)
      expect(text).toContain(`"sourceId" IS NULL`)
      expect(text).toContain("LIKE 'email:%'")
    }
    expect(collectSqlText(set.awaitingHumanReplyClosedAt)).toContain("GREATEST")
  })

  test("close by the bot is guarded by botEnabled and never advances the stale-event marker", () => {
    const set = humanReplyWindowSet({ close: at, actor: "bot" })

    expect(collectSqlText(set.awaitingHumanReplySince)).toContain(
      `"botEnabled"`,
    )
    expect(set.awaitingHumanReplyClosedAt).toBeUndefined()
  })

  test("close only clears a window that started at or before the close instant", () => {
    const set = humanReplyWindowSet({ close: at, actor: "archive" })

    expect(collectSqlText(set.awaitingHumanReplySince)).toContain(
      `"awaitingHumanReplySince" <= `,
    )
    expect(collectSqlParams(set.awaitingHumanReplySince)).toContain(
      at.toISOString(),
    )
  })

  test("reopen only fires for an unanswered, unclosed direct-conversation message", () => {
    const text = collectSqlText(reopenIfUnansweredSince())

    expect(text).toContain(`"awaitingHumanReplySince" IS NULL`)
    expect(text).toContain(`"sourceId" IS NULL`)
    expect(text).toContain("LIKE 'email:%'")
    expect(text).toContain(`"contactRepliedAt" > COALESCE("adminRepliedAt"`)
    expect(text).toContain(
      `"contactRepliedAt" > COALESCE("awaitingHumanReplyClosedAt"`,
    )
  })
})

describe("conversationService window transitions on existing UPDATEs", () => {
  const baseProps = {
    workspaceId: "ws-1",
    conversationId: "conv-1",
    contactInboxId: "ci-1",
    contactId: "contact-1",
    tracking: {},
  }
  const at = new Date("2026-10-18T09:00:00.000Z")

  beforeEach(() => {
    vi.clearAllMocks()
  })

  const lastSet = () => set.mock.calls.at(-1)?.[0] as Record<string, unknown>

  test("a contact message opens the window at the message time", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      contactRepliedAt: at,
    })

    const setArg = lastSet()
    expect(collectSqlText(setArg.awaitingHumanReplySince)).toContain("LEAST")
    expect(collectSqlParams(setArg.awaitingHumanReplySince)).toContain(
      at.toISOString(),
    )
    expect(setArg).not.toHaveProperty("awaitingHumanReplyClosedAt")
  })

  test("a native-app outgoing echo closes as externalHuman without opening", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      isExternalHumanEcho: true,
    })

    const setArg = lastSet()
    expect(setArg).not.toHaveProperty("contactRepliedAt")
    expect(collectSqlText(setArg.awaitingHumanReplySince)).toContain(
      "THEN NULL",
    )
    expect(collectSqlText(setArg.awaitingHumanReplySince)).not.toContain(
      "botEnabled",
    )
    expect(setArg).toHaveProperty("awaitingHumanReplyClosedAt")
  })

  test("a native-app outgoing echo advances adminRepliedAt without a response metric", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      isExternalHumanEcho: true,
    })

    const setArg = lastSet()
    expect(collectSqlText(setArg.adminRepliedAt)).toContain("GREATEST")
    expect(collectSqlParams(setArg.adminRepliedAt)).toContainEqual(at)
    expect(emit).not.toHaveBeenCalled()
  })

  test("an inbound write that is not a human echo never touches adminRepliedAt", async () => {
    await conversationService.recordInboundActivity({
      ...baseProps,
      at,
      contactRepliedAt: at,
    })

    expect(lastSet()).not.toHaveProperty("adminRepliedAt")
  })

  test("an inbound write that is neither touches no window column", async () => {
    await conversationService.recordInboundActivity({ ...baseProps, at })

    expect(lastSet()).not.toHaveProperty("awaitingHumanReplySince")
  })

  test("bot sends close the window by default and not when the caller opts out", async () => {
    await conversationService.recordOutboundMessageActivity({
      ...baseProps,
      at,
    })
    expect(collectSqlText(lastSet().awaitingHumanReplySince)).toContain(
      `"botEnabled"`,
    )
    expect(lastSet()).not.toHaveProperty("awaitingHumanReplyClosedAt")

    await conversationService.recordOutboundMessageActivity({
      ...baseProps,
      at,
      closeHumanReplyWindow: false,
    })
    expect(lastSet()).not.toHaveProperty("awaitingHumanReplySince")
    expect(lastSet()).not.toHaveProperty("awaitingHumanReplyClosedAt")
  })

  test("flow-step sends close the window unless closeHumanReplyWindow is false", async () => {
    await conversationService.recordOutboundFlowStep({
      ...baseProps,
      at,
      currentStep: "s2",
    })
    expect(lastSet()).toHaveProperty("awaitingHumanReplySince")
    expect(lastSet()).not.toHaveProperty("awaitingHumanReplyClosedAt")

    await conversationService.recordOutboundFlowStep({
      ...baseProps,
      at,
      currentStep: "s3",
      closeHumanReplyWindow: false,
    })
    expect(lastSet()).toEqual({
      currentStep: "s3",
      lastActivityAt: expect.anything(),
    })
  })

  test("updateFlowStepState applies contactLastReadAt and an explicit transition", async () => {
    await conversationService.updateFlowStepState({
      workspaceId: "ws-1",
      conversationId: "conv-1",
      contactLastReadAt: at,
      humanReplyWindow: { open: at },
    })

    // Advance-only: a late inbound must not move the read mark backwards.
    expect(collectSqlText(lastSet().contactLastReadAt)).toContain("GREATEST(")
    expect(collectSqlParams(lastSet().contactLastReadAt)).toContain(at)
    expect(lastSet()).toHaveProperty("awaitingHumanReplySince")
  })
})
describe("conversationService.updateAssignment", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    returning.mockResolvedValue([{ contactId: "contact-1", id: "conv-1" }])
    selectForUpdate.mockResolvedValue([
      {
        assignedInboxTeamId: "team-before",
        assignedUserId: "user-before",
        id: "conv-1",
      },
    ])
  })

  test("passes silent through the worker assignment wrapper", async () => {
    findByWorkspaceIdAndUserId.mockResolvedValue({ id: "user-after" })

    await conversationService.assignOneOrSkip({
      workspaceId: "ws-1",
      conversation: {
        contactId: "contact-1",
        id: "conv-1",
      },
      assignedId: "u_user-after",
      silent: true,
      triggerContext: { triggerType: "flow_action" },
    })

    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("invalidates and queues the assignment notification when silent", async () => {
    await conversationService.updateAssignment({
      workspaceId: "ws-1",
      conversations: [{ contactId: "contact-1", id: "conv-1" }],
      assignedInboxTeamId: "team-after",
      assignedUserId: "user-after",
      silent: true,
      triggerContext: { triggerType: "flow_action" },
    })

    expect(invalidateCacheByTags).toHaveBeenCalledWith([
      "conversations",
      "conversations:ws-1",
      "conversations:conv-1",
    ])
    expect(chatQueueAdd).toHaveBeenCalledTimes(1)
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("defers assignment effects until the transaction commits", async () => {
    let afterCommit: (() => Promise<void>) | undefined
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({ for: selectForUpdate }),
        }),
      }),
      update,
    }

    await conversationService.updateAssignment({
      workspaceId: "ws-1",
      conversations: [{ contactId: "contact-1", id: "conv-1" }],
      assignedInboxTeamId: "team-after",
      assignedUserId: "user-after",
      triggerContext: { triggerType: "flow_action" },
      tx: tx as never,
      afterCommit: (callback) => {
        afterCommit = callback
      },
    })

    expect(afterCommit).toBeDefined()
    expect(invalidateCacheByTags).not.toHaveBeenCalled()
    await afterCommit?.()
    expect(invalidateCacheByTags).toHaveBeenCalled()
  })

  test("routes an unassignment to the prior assignee and team from the locked database row", async () => {
    await conversationService.updateAssignment({
      workspaceId: "ws-1",
      conversations: [{ contactId: "contact-1", id: "conv-1" }],
      assignedInboxTeamId: null,
      assignedUserId: null,
      triggerContext: { triggerType: "flow_action" },
    })

    expect(queueWorkspaceRealtimeEvent).toHaveBeenCalledWith("ws-1", {
      eventType: "conversationAssigned",
      data: {
        assignedInboxTeamId: null,
        assignedUserId: null,
        conversationIds: ["conv-1"],
      },
      route: {
        assignedTeamIds: ["team-before"],
        assignedUserIds: ["user-before"],
      },
    })
  })
})

describe("conversationService.assignByContactIds onlyFromAssignees", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("passes the allowed assignees to the locked update", async () => {
    findByWorkspaceIdAndUserId.mockResolvedValue({ id: "user-new" })
    vi.spyOn(conversationService, "findManyByContactIds").mockResolvedValue([
      { id: "conv-1", contactId: "c-1" },
    ] as never)
    const updateAssignment = vi
      .spyOn(conversationService, "updateAssignment")
      .mockResolvedValue([])

    await conversationService.assignByContactIds({
      workspaceId: "ws-1",
      contactIds: ["c-1"],
      assignedId: "u_user-new",
      triggerContext: { triggerSource: "pipeline" },
      onlyFromAssignees: [null, "u_user-old"],
    })

    expect(updateAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        conversations: [{ id: "conv-1", contactId: "c-1" }],
        onlyFromAssignees: [null, "u_user-old"],
      }),
    )
    updateAssignment.mockRestore()
  })

  test("the locked update skips rows someone else took meanwhile", async () => {
    // Under the row lock the conversation turns out to be with another agent.
    selectForUpdate.mockResolvedValue([
      { id: "conv-1", assignedUserId: "user-other", assignedInboxTeamId: null },
    ])

    const updated = await conversationService.updateAssignment({
      workspaceId: "ws-1",
      conversations: [{ id: "conv-1", contactId: "c-1" }],
      assignedUserId: "user-new",
      assignedInboxTeamId: null,
      onlyFromAssignees: [null, "u_user-old"],
      triggerContext: { triggerType: "conversation_assigned" },
    })

    expect(update).not.toHaveBeenCalled()
    expect(updated).toEqual([])
    expect(queueWorkspaceRealtimeEvent).not.toHaveBeenCalled()
  })

  test("the locked update changes a row still with an allowed assignee", async () => {
    selectForUpdate.mockResolvedValue([
      { id: "conv-1", assignedUserId: "user-old", assignedInboxTeamId: null },
    ])
    returning.mockResolvedValue([{ id: "conv-1", contactId: "c-1" }])

    await conversationService.updateAssignment({
      workspaceId: "ws-1",
      conversations: [{ id: "conv-1", contactId: "c-1" }],
      assignedUserId: "user-new",
      assignedInboxTeamId: null,
      onlyFromAssignees: [null, "u_user-old"],
      triggerContext: { triggerType: "conversation_assigned" },
    })

    expect(update).toHaveBeenCalledTimes(1)
  })

  test("conversationAssigneeId prefers the user, then the team, else null", () => {
    expect(
      conversationAssigneeId({ assignedUserId: "u", assignedInboxTeamId: "t" }),
    ).toBe("u_u")
    expect(
      conversationAssigneeId({
        assignedUserId: null,
        assignedInboxTeamId: "t",
      }),
    ).toBe("t_t")
    expect(
      conversationAssigneeId({
        assignedUserId: null,
        assignedInboxTeamId: null,
      }),
    ).toBeNull()
  })
})

describe("conversationService.findWithFullRelations", () => {
  test("loads the assigned user without the secret column", async () => {
    const findFirst = vi.fn().mockResolvedValue(undefined)

    await conversationService.findWithFullRelations({
      where: { id: "conversation-1" },
      tx: { query: { conversationModel: { findFirst } } } as never,
    })

    expect(findFirst.mock.calls[0]?.[0]?.with.assignedUser).toEqual({
      columns: { connectionAuthorizations: false },
    })
  })
})
