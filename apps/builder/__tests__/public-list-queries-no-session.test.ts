// @vitest-environment node

// Pins the invariant fixed in this PR: public (workspace-token) list
// endpoints must never resolve a better-auth session. A Bearer-token request
// has no session, so any of these six query functions calling
// `assertCurrentUserCanAccessChatbot` (which resolves the session) would 400
// every public list call — see docs/developer/workspace-api-tokens.md.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, test, vi } from "vitest"

const USE_SERVER_DIRECTIVE_RE = /^\s*["']use server["']/m

const mocks = vi.hoisted(() => ({
  assertCurrentUserCanAccessChatbot: vi.fn(() => {
    throw new Error("assertCurrentUserCanAccessChatbot must not be called")
  }),
  findMany: vi.fn().mockResolvedValue([]),
  count: vi.fn().mockResolvedValue(0),
  listByWorkspace: vi.fn().mockResolvedValue([]),
  listInboxPage: vi.fn().mockResolvedValue({ rows: [], nextCursor: null }),
  findLastByConversation: vi.fn().mockResolvedValue([]),
  findLastByConversations: vi.fn().mockResolvedValue(new Map()),
  findWithFullRelations: vi.fn().mockResolvedValue({
    id: "conv-1",
    contactId: "contact-1",
    contactInboxes: [],
    conversationParticipants: [],
    lastActivityAt: null,
  }),
  findByIdWithUrls: vi.fn().mockResolvedValue({ id: "msg-1" }),
  broadcastListWithRelations: vi.fn().mockResolvedValue([]),
  broadcastCount: vi.fn().mockResolvedValue(0),
  sequenceListWithCounts: vi.fn().mockResolvedValue([]),
  sequenceCount: vi.fn().mockResolvedValue(0),
  sequenceFindWithSteps: vi.fn().mockResolvedValue({
    id: "seq-1",
    sequenceSteps: [],
  }),
  listWorkspaceMembersPaginated: vi
    .fn()
    .mockResolvedValue({ data: [], pageCount: 0 }),
  listErrorLogsService: vi.fn().mockResolvedValue({ data: [], pageCount: 0 }),
  resolveMediaUrl: vi.fn(
    async (
      ref: {
        avatar?: string | null
        channel?: string
        contactInboxId?: string
        kind: "attachment" | "avatar"
      },
      finalize: (key: string) => string | Promise<string>,
    ) => {
      if (ref.kind !== "avatar") {
        return null
      }
      if (ref.avatar) {
        return await finalize(ref.avatar)
      }
      return ref.channel && ["messenger", "instagram"].includes(ref.channel)
        ? `https://app.example.com/media/avatar/${ref.contactInboxId}`
        : null
    },
  ),
  resolveTenantSettings: vi
    .fn()
    .mockResolvedValue({ storageUrl: "https://storage.example.com" }),
}))

vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: mocks.assertCurrentUserCanAccessChatbot,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      errorLogModel: { findMany: mocks.findMany },
      workspaceMemberModel: { findMany: mocks.findMany },
    },
    $count: mocks.count,
  },
  eq: vi.fn(),
  relationsFilterToSQL: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactModel: {},
  createSelectSchema: () => ({ omit: () => ({}) }),
  errorLogModel: { id: "errorLogModelId" },
  workspaceMemberModel: { id: "workspaceMemberModelId" },
}))

vi.mock("@chatbotx.io/database/utils", () => ({
  getPaginationWithDefaults: (input: { page?: number; perPage?: number }) => ({
    limit: input.perPage ?? 10,
    offset: ((input.page ?? 1) - 1) * (input.perPage ?? 10),
  }),
  likeContains: (value: string) => value,
  // The real helper always returns an object (`{}` when nothing is sortable),
  // never `undefined` — `listErrorLogs` reads its keys to decide whether to
  // fall back to a deterministic order.
  parseOrderByAsObject: () => ({}),
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  rootFolderId: "0",
  withBroadcastTargets: { targets: true },
}))

vi.mock("@chatbotx.io/utils/error-log", () => ({
  errorLogProviders: { safeParse: () => ({ success: false }) },
  errorLogProvidersMatchingLabel: () => [],
}))

vi.mock("@chatbotx.io/business", () => ({
  AVATAR_HYDRATION_CHANNELS: new Set(["messenger", "instagram"]),
  inboxTeamService: { listByWorkspace: mocks.listByWorkspace },
  listInboxPage: mocks.listInboxPage,
  // No review thread on these pages: the review lookup returns nothing.
  reviewService: { findWithInboxByIds: async () => [] },
  conversationService: {
    findWithFullRelations: mocks.findWithFullRelations,
  },
  messageService: { findByIdWithUrls: mocks.findByIdWithUrls },
  resolveMediaUrl: mocks.resolveMediaUrl,
  resolveTenantSettings: mocks.resolveTenantSettings,
  broadcastService: {
    list: async (input: { page?: number; perPage?: number }) => {
      const pagination = {
        limit: input.perPage ?? 10,
        offset: ((input.page ?? 1) - 1) * (input.perPage ?? 10),
      }
      const [data, total] = await Promise.all([
        mocks.broadcastListWithRelations(input),
        mocks.broadcastCount(input),
      ])
      return { data, pageCount: Math.ceil(total / pagination.limit) }
    },
  },
  workspaceMemberService: {
    listPaginated: mocks.listWorkspaceMembersPaginated,
  },
}))

vi.mock("@chatbotx.io/business/sequence", () => ({
  sequenceService: {
    findWithSteps: mocks.sequenceFindWithSteps,
    list: async (input: { page?: number; perPage?: number }) => {
      const pagination = {
        limit: input.perPage ?? 10,
        offset: ((input.page ?? 1) - 1) * (input.perPage ?? 10),
      }
      const [data, total] = await Promise.all([
        mocks.sequenceListWithCounts(input),
        mocks.sequenceCount(input),
      ])
      return { data, pageCount: Math.ceil(total / pagination.limit) }
    },
  },
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  listErrorLogs: mocks.listErrorLogsService,
}))

vi.mock("@chatbotx.io/business/ads-conversion/channel-fields", () => ({
  resolveAdReferral: () => null,
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  notFoundException: (message: string) => new Error(message),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxOperationalColumns: { sourceIdentityHistory: false },
  recentParticipantsRelation: { limit: 3 },
  createMessageRepository: vi.fn().mockResolvedValue({
    findLastByConversation: mocks.findLastByConversation,
    findLastByConversations: mocks.findLastByConversations,
  }),
  broadcastRepository: {
    listWithRelations: mocks.broadcastListWithRelations,
    count: mocks.broadcastCount,
  },
  sequenceRepository: {
    listWithCounts: mocks.sequenceListWithCounts,
    count: mocks.sequenceCount,
    findWithSteps: mocks.sequenceFindWithSteps,
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findMany.mockResolvedValue([])
  mocks.count.mockResolvedValue(0)
  mocks.listByWorkspace.mockResolvedValue([])
  mocks.listInboxPage.mockResolvedValue({ rows: [], nextCursor: null })
  mocks.findLastByConversation.mockResolvedValue([])
  mocks.findLastByConversations.mockResolvedValue(new Map())
  mocks.findWithFullRelations.mockResolvedValue({
    id: "conv-1",
    contactId: "contact-1",
    contactInboxes: [],
    conversationParticipants: [],
    lastActivityAt: null,
  })
  mocks.findByIdWithUrls.mockResolvedValue({ id: "msg-1" })
  mocks.broadcastListWithRelations.mockResolvedValue([])
  mocks.broadcastCount.mockResolvedValue(0)
  mocks.sequenceListWithCounts.mockResolvedValue([])
  mocks.sequenceCount.mockResolvedValue(0)
  mocks.sequenceFindWithSteps.mockResolvedValue({
    id: "seq-1",
    sequenceSteps: [],
  })
  mocks.listWorkspaceMembersPaginated.mockResolvedValue({
    data: [],
    pageCount: 0,
  })
  mocks.listErrorLogsService.mockResolvedValue({ data: [], pageCount: 0 })
})

describe("public list queries never depend on a session", () => {
  test("listBroadcasts resolves without a session", async () => {
    const { listBroadcasts } = await import(
      "../src/features/broadcasts/queries"
    )
    await expect(
      listBroadcasts({
        workspaceId: "ws-1",
        page: 1,
        perPage: 10,
        name: null,
        sort: [{ id: "createdAt", desc: true }],
        status: null,
      }),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("listSequences resolves without a session", async () => {
    const { listSequences } = await import("../src/features/sequences/queries")
    await expect(
      listSequences({ workspaceId: "ws-1", page: 1, perPage: 10 }),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("sequenceService.findWithSteps resolves without a session", async () => {
    const { sequenceService } = await import("@chatbotx.io/business/sequence")
    await expect(
      sequenceService.findWithSteps({ workspaceId: "ws-1", id: "seq-1" }),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("listErrorLogs resolves without a session", async () => {
    const { listErrorLogs } = await import("@chatbotx.io/business/error-log")
    await expect(listErrorLogs({ workspaceId: "ws-1" })).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("listWorkspaceMembers resolves without a session", async () => {
    const { listWorkspaceMembers } = await import(
      "../src/features/workspace-members/queries"
    )
    await expect(
      listWorkspaceMembers({
        workspaceId: "ws-1",
        page: 1,
        perPage: 10,
        keyword: null,
      }),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("listInboxTeams resolves without a session", async () => {
    const { listInboxTeams } = await import(
      "../src/enterprise/features/inbox-teams/queries"
    )
    await expect(listInboxTeams({ workspaceId: "ws-1" })).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("listConversations resolves without a session", async () => {
    const { listConversations } = await import(
      "../src/features/conversations/queries/list-conversations.query"
    )
    await expect(
      listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      ),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("findConversation resolves without a session", async () => {
    const { findConversation } = await import(
      "../src/features/conversations/queries/list-conversations.query"
    )
    await expect(
      findConversation(
        { workspaceId: "ws-1", id: "conv-1" },
        { includeEmailAndPhone: true },
      ),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })

  test("findMessage resolves without a session", async () => {
    const { findMessage } = await import("../src/features/messages/queries")
    await expect(
      findMessage({
        workspaceId: "ws-1",
        id: "msg-1",
        createdAt: new Date(),
      }),
    ).resolves.toBeDefined()
    expect(mocks.assertCurrentUserCanAccessChatbot).not.toHaveBeenCalled()
  })
})

describe("findConversation/findMessage query files are not Next.js server actions", () => {
  // These files export `findConversation`/`findMessage`, which deliberately
  // skip `assertCurrentUserCanAccessChatbot` because their only callers
  // (api/private.ts, api/public.ts) already sit behind oRPC middleware. A
  // `"use server"` directive would turn every export into a callable Next.js
  // server action reachable directly from client code with no middleware in
  // front of it, reopening the auth gap this PR closed. See
  // AGENTS.md invariant #9 and .agents/rules/data-access.md.
  const queryFiles = [
    "../src/features/conversations/queries/list-conversations.query.ts",
    "../src/features/messages/queries/index.ts",
  ]

  for (const relativePath of queryFiles) {
    test(`${relativePath} has no "use server" directive`, () => {
      const source = readFileSync(
        join(import.meta.dirname, relativePath),
        "utf8",
      )
      expect(source).not.toMatch(USE_SERVER_DIRECTIVE_RE)
    })
  }
})
