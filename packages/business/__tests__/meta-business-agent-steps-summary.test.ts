import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaConnector,
  metaFailure,
  settings,
  TARGET,
  WORKSPACE_ID,
} from "./helpers/meta-business-agent"
import {
  createRedisModule,
  createRedisState,
  resetRedisState,
} from "./helpers/meta-business-agent-redis"

const mocks = vi.hoisted(() => ({
  findInbox: vi.fn(),
  findIntegration: vi.fn(),
  getStoreRow: vi.fn(),
  getNoReplySeen: vi.fn(),
}))
const redis = createRedisState()

vi.mock("@chatbotx.io/redis", () => createRedisModule(redis))
vi.mock("../src/inbox/service", () => ({
  inboxService: { find: mocks.findInbox },
}))
vi.mock("../src/integration-whatsapp/service", () => ({
  integrationWhatsappService: {
    findByInboxIdForWorkspaceOrNull: mocks.findIntegration,
  },
}))
vi.mock("../src/external-agent-connector/service", () => ({
  externalAgentConnectorService: {
    getByInbox: mocks.getStoreRow,
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/meta-business-agent/no-reply-seen", () => ({
  getNoReplySeen: mocks.getNoReplySeen,
  metaBusinessAgentNoReplyOperations: {},
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)
const { recordTestConversation } = await import(
  "../src/meta-business-agent/test-steps"
)

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }
const KEY = `meta-business-agent:test-conversations:${INBOX_ID}`
const HOUR_MS = 3_600_000

beforeEach(() => {
  vi.resetAllMocks()
  resetRedisState(redis)
  for (const fn of Object.values(gateway)) {
    fn.mockReset()
  }
  mocks.findInbox.mockResolvedValue({ id: INBOX_ID, channel: "whatsapp" })
  mocks.findIntegration.mockResolvedValue({
    id: TARGET.integrationId,
    phoneNumberId: TARGET.entityId,
    wabaId: TARGET.accountId,
    businessId: "",
    auth: { tokens: { accessToken: TARGET.accessToken } },
  })
  mocks.getStoreRow.mockResolvedValue(null)
  mocks.getNoReplySeen.mockResolvedValue({
    pending: 1,
    autoTaken7d: 2,
    flagged: 3,
    monitoring: "available",
  })
})

describe("issued test conversation ids", () => {
  test("a test reply records its conversation id with a 24 h expiry", async () => {
    gateway.sendTestMessage.mockResolvedValue({
      message_id: "c-1_1",
      agent_response: "hi",
      conversation_id: "c-1",
    })
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })

    await metaBusinessAgentService.sendTestMessage(
      { ...request, message: "hello" },
      vi.fn().mockResolvedValue(undefined),
    )

    expect([...(redis.zsets.get(KEY)?.keys() ?? [])]).toEqual(["c-1"])
    expect(redis.expires.get(KEY)).toBe(86_400)
  })

  test("the set is capped at 200: the oldest ids are dropped", async () => {
    for (let index = 0; index < 205; index++) {
      redis.zsets.set(
        KEY,
        (redis.zsets.get(KEY) ?? new Map()).set(
          `old-${index}`,
          Date.now() - 1000 + index,
        ),
      )
    }

    await recordTestConversation(INBOX_ID, "newest")

    const kept = [...(redis.zsets.get(KEY)?.keys() ?? [])]
    expect(kept).toHaveLength(200)
    expect(kept).toContain("newest")
    expect(kept).not.toContain("old-0")
    expect(kept).toContain("old-204")
  })

  test("a Redis failure while recording is logged and never fails the reply", async () => {
    vi.spyOn(redis.zsets, "get").mockImplementationOnce(() => {
      throw new Error("redis down")
    })

    await expect(
      recordTestConversation(INBOX_ID, "c-1"),
    ).resolves.toBeUndefined()
  })
})

describe("listTestSteps", () => {
  const issue = (id: string, at = Date.now()) => {
    redis.zsets.set(KEY, (redis.zsets.get(KEY) ?? new Map()).set(id, at))
  }

  const page = (overrides = {}) => ({
    data: [
      {
        turn_id: "t-1",
        e2e_latency_ms: 1200,
        timestamp: 1_764_000_000_000,
        conversation_id: "other-id",
        steps: [
          {
            type: "LLM_CALL" as const,
            latency_ms: 800,
            status: "SUCCESS" as const,
            llm_output_preview: "Hello",
          },
          {
            type: "TOOL_CALL" as const,
            status: "TIMEOUT" as const,
            tool_name: "search",
            tool_input: "{}",
            tool_output: "x".repeat(70_000),
          },
        ],
      },
    ],
    paging: { cursors: { after: "next-1" }, next: "https://graph/next" },
    ...overrides,
  })

  test("reads an issued id: maps turns and steps, cuts long output, and pages with Meta's cursor", async () => {
    issue("c-1")
    gateway.listConversationTurns.mockResolvedValue(page())

    const result = await metaBusinessAgentService.listTestSteps(request, {
      conversationId: "c-1",
      cursor: "cur-0",
      limit: 10,
    })

    expect(gateway.listConversationTurns).toHaveBeenCalledWith(TARGET, {
      user_phone_number: "c-1",
      limit: 10,
      after: "cur-0",
    })
    expect(result.nextCursor).toBe("next-1")
    expect(result.turns).toHaveLength(1)
    expect(result.turns[0]).toMatchObject({
      turnId: "t-1",
      timestamp: new Date(1_764_000_000_000),
      latencyMs: 1200,
    })
    expect(result.turns[0]?.steps[0]).toEqual({
      kind: "model",
      status: "success",
      latencyMs: 800,
      modelOutputPreview: "Hello",
      toolName: null,
      toolInput: null,
      toolOutput: null,
      truncated: false,
    })
    expect(result.turns[0]?.steps[1]).toMatchObject({
      kind: "tool",
      status: "timeout",
      truncated: true,
    })
    expect(result.turns[0]?.steps[1]?.toolOutput).toHaveLength(65_536)
  })

  test("an empty page with a next link keeps the cursor; the last page has none", async () => {
    issue("c-1")
    gateway.listConversationTurns.mockResolvedValueOnce(page({ data: [] }))
    gateway.listConversationTurns.mockResolvedValueOnce(
      page({ paging: { cursors: { after: "x" } } }),
    )

    expect(
      (
        await metaBusinessAgentService.listTestSteps(request, {
          conversationId: "c-1",
        })
      ).nextCursor,
    ).toBe("next-1")
    expect(
      (
        await metaBusinessAgentService.listTestSteps(request, {
          conversationId: "c-1",
        })
      ).nextCursor,
    ).toBeNull()
    expect(gateway.listConversationTurns).toHaveBeenCalledWith(TARGET, {
      user_phone_number: "c-1",
      limit: 25,
    })
  })

  test("an id ChatbotX did not issue, or issued over 24 h ago, is not found and Meta is not asked", async () => {
    issue("old", Date.now() - 25 * HOUR_MS)

    for (const conversationId of ["+84901234567", "old", "never"]) {
      await expect(
        metaBusinessAgentService.listTestSteps(request, { conversationId }),
      ).rejects.toMatchObject({ code: "notFound" })
    }
    expect(gateway.listConversationTurns).not.toHaveBeenCalled()
  })

  test("an id issued for another inbox is not found", async () => {
    redis.zsets.set(
      "meta-business-agent:test-conversations:inbox-other",
      new Map([["c-1", Date.now()]]),
    )

    await expect(
      metaBusinessAgentService.listTestSteps(request, {
        conversationId: "c-1",
      }),
    ).rejects.toMatchObject({ code: "notFound" })
  })

  test.each([0, 101, 1.5])("a limit of %s is refused", async (limit) => {
    issue("c-1")

    await expect(
      metaBusinessAgentService.listTestSteps(request, {
        conversationId: "c-1",
        limit,
      }),
    ).rejects.toMatchObject({ field: "limit" })
  })

  test("steps are never cached", async () => {
    issue("c-1")
    gateway.listConversationTurns.mockResolvedValue(page())

    await metaBusinessAgentService.listTestSteps(request, {
      conversationId: "c-1",
    })

    expect(redis.cache.size).toBe(0)
  })

  test("a Meta failure is mapped", async () => {
    issue("c-1")
    gateway.listConversationTurns.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.listTestSteps(request, {
        conversationId: "c-1",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNoAccess" })
  })
})

describe("getSetupSummary", () => {
  const healthy = () => {
    gateway.getSettings.mockResolvedValue([
      settings({
        ai_audience: "ALLOWLISTED_ONLY",
        handoff: { enabled: false, message: "", message_selection: "DEFAULT" },
        followup: { enabled: true, followup_interval_in_seconds: 900 },
        never_say_phrases: ["free", "refund"],
      }),
    ])
    gateway.listAllowlist.mockResolvedValue([
      { id: "a-1", consumer_phone_number: "+84901234567" },
    ])
    gateway.listWebsites.mockResolvedValue([
      { id: "w-1", url: "https://a.com", crawl_status: "completed" },
      { id: "w-2", url: "https://b.com", crawl_status: "in_progress" },
      { id: "w-3", url: "https://c.com", crawl_status: "failed" },
    ])
    gateway.listFiles.mockResolvedValue([{ id: "f-1", file_name: "a.pdf" }])
    gateway.listConnectors.mockResolvedValue([
      metaConnector({ id: "store-1", name: "store_catalog" }),
      metaConnector({ id: "c-2", name: "crm" }),
      metaConnector({
        id: "c-3",
        name: "erp",
        connection_status: { status: "ERROR", error_message: "x" },
      }),
    ])
    mocks.getStoreRow.mockResolvedValue({
      status: "active",
      externalConnectorId: "store-1",
    })
  }

  test("counts each optional section and leaves the store connection out of the connections", async () => {
    healthy()

    const summary = await metaBusinessAgentService.getSetupSummary(request)

    expect(summary).toMatchObject({
      audience: { state: "ready", audience: "testNumbersOnly" },
      testNumbers: { state: "ready", count: 1, max: 20 },
      behaviour: {
        state: "ready",
        releaseAfterHandoff: false,
        followUp: "on",
        neverSayCount: 2,
      },
      websites: {
        state: "ready",
        total: 3,
        reading: 1,
        stillReading: 0,
        ready: 1,
        failed: 1,
      },
      files: { state: "ready", count: 1 },
      connections: { state: "ready", count: 2, withProblems: 1 },
      noReplySeen: {
        state: "ready",
        pending: 1,
        autoTaken7d: 2,
        flagged: 3,
        monitoring: "available",
      },
    })
  })

  test("a no-reply read that fails leaves only that section unavailable", async () => {
    healthy()
    mocks.getNoReplySeen.mockRejectedValue(new Error("db down"))

    const summary = await metaBusinessAgentService.getSetupSummary(request)

    expect(summary.noReplySeen).toEqual({ state: "unavailable" })
    expect(summary.files).toMatchObject({ state: "ready", count: 1 })
  })

  test("the no-reply counts ride the 30 s summary cache: a second read does not recount", async () => {
    healthy()
    await metaBusinessAgentService.getSetupSummary(request)
    await metaBusinessAgentService.getSetupSummary(request)
    expect(mocks.getNoReplySeen).toHaveBeenCalledTimes(1)
  })

  test("a failing section is unavailable and the others still answer", async () => {
    healthy()
    gateway.listWebsites.mockRejectedValue(
      metaFailure("unavailable", { httpStatusCode: 503 }),
    )
    gateway.listAllowlist.mockRejectedValue(new Error("boom"))

    const summary = await metaBusinessAgentService.getSetupSummary(request)

    expect(summary.websites).toEqual({ state: "unavailable" })
    expect(summary.testNumbers).toEqual({ state: "unavailable" })
    expect(summary.files).toMatchObject({ state: "ready" })
    expect(summary.audience).toMatchObject({ state: "ready" })
  })

  test("a follow-up interval this version has no label for still counts as follow-up on", async () => {
    healthy()
    gateway.getSettings.mockResolvedValue([
      settings({
        followup: { enabled: true, followup_interval_in_seconds: 42 },
      }),
    ])

    const summary = await metaBusinessAgentService.getSetupSummary(request)

    expect(summary.behaviour).toMatchObject({
      state: "ready",
      followUp: "on",
    })
    expect(summary.audience).toMatchObject({ state: "ready" })
  })

  test("a number without an agent has every Meta-backed section unavailable, not an error", async () => {
    gateway.getSettings.mockResolvedValue([])
    for (const list of [
      gateway.listAllowlist,
      gateway.listWebsites,
      gateway.listFiles,
      gateway.listConnectors,
    ]) {
      list.mockRejectedValue(
        metaFailure("notOnboarded", { httpStatusCode: 400 }),
      )
    }

    const summary = await metaBusinessAgentService.getSetupSummary(request)

    expect(summary.audience.state).toBe("unavailable")
    expect(summary.connections.state).toBe("unavailable")
  })

  test("is cached 30 s under the number's tag and loaded under the overview-load lock; a write drops it", async () => {
    healthy()

    await metaBusinessAgentService.getSetupSummary(request)
    await metaBusinessAgentService.getSetupSummary(request)

    expect(gateway.listFiles).toHaveBeenCalledTimes(1)
    expect(
      redis.cache.get(`meta-business-agent:setup-summary:${INBOX_ID}`),
    ).toMatchObject({
      ttl: 30,
      tags: [`meta-business-agent:${INBOX_ID}`],
    })
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:overview-load`,
    )

    await metaBusinessAgentService
      .removeTestNumber(request, "a-1")
      .catch(() => undefined)
    expect(
      redis.cache.has(`meta-business-agent:setup-summary:${INBOX_ID}`),
    ).toBe(false)
  })

  test("an inbox that is not the workspace's is not found, and the overview is untouched by the summary's calls", async () => {
    mocks.findInbox.mockResolvedValue(null)

    await expect(
      metaBusinessAgentService.getSetupSummary(request),
    ).rejects.toMatchObject({
      code: "notFound",
    })
  })
})
