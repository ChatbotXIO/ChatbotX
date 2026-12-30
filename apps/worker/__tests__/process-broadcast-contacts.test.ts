import { broadcastChannelCapabilities } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ── service spies (replace direct db.* calls in the handler) ─────────────────
const listSendableById = vi.fn()
const listPendingRecipients = vi.fn()
const markContactFailedSpy = vi.fn()

type MarkContactFailedCall = {
  broadcastId: string
  contactId: string
  reason: string
}
const markContactFailedCalls: MarkContactFailedCall[] = []

// ── queue spies ───────────────────────────────────────────────────────────────
const chatAddSpy = vi.fn()
const integrationAddSpy = vi.fn()
const scheduleAddSpy = vi.fn()

// ── logger spy ────────────────────────────────────────────────────────────────
const loggerErrorSpy = vi.fn()
const loggerInfoSpy = vi.fn()
const loggerDebugSpy = vi.fn()

// ── business service spies ───────────────────────────────────────────────────
const blockedOwnerGuard = vi.fn()
// Mutable so the hoisted mock factory closure observes per-test updates.
const blockedOwnerGuardBlocked = { blocked: false }
const markHandoffCompleted = vi.fn()
const markContactSentIfSending = vi.fn()
const claimDispatchWindow = vi.fn()
const listSendInboxes = vi.fn()
const listHeadPendingInboxes = vi.fn()
const estimateStartNodeMessages = vi.fn()
const bookSends = vi.fn()
const claimInFlight = vi.fn()
const releaseInFlight = vi.fn()
const renewInFlight = vi.fn()
const hmget = vi.fn()
// HMGET finishedOn timestamp: a job still queued, a finished one, a removed one.
const QUEUED_JOB_FIELDS = [null, "1700000000000"]
const FINISHED_JOB_FIELDS = ["1700000001000", "1700000000000"]
const MISSING_JOB_FIELDS = [null, null]
const listDrainedInboxIds = vi.fn()
const markInboxesDrained = vi.fn()
// Mutable so the hoisted env mock observes per-test updates.
const workerEnv: { BROADCAST_SPREAD_SENDS?: string } = {}

// ── mocks ─────────────────────────────────────────────────────────────────────
vi.mock("@chatbotx.io/business", () => ({
  withBlockedOwnerGuard: async (
    workspaceId: unknown,
    fn: () => Promise<unknown>,
  ) => {
    blockedOwnerGuard(workspaceId)
    if (blockedOwnerGuardBlocked.blocked) {
      return
    }
    return await fn()
  },
  broadcastService: {
    markHandoffCompleted: (...args: unknown[]) => markHandoffCompleted(...args),
    markContactSentIfSending: (...args: unknown[]) =>
      markContactSentIfSending(...args),
    listSendableById: (...args: unknown[]) => listSendableById(...args),
    listPendingRecipients: (...args: unknown[]) =>
      listPendingRecipients(...args),
    markContactFailed: (input: MarkContactFailedCall) => {
      markContactFailedCalls.push(input)
      return markContactFailedSpy(input)
    },
    claimDispatchWindow: (...args: unknown[]) => claimDispatchWindow(...args),
    // Tests give the connected inboxes as a plain array (every target
    // connected) or the full `{ inboxes, resolvedInboxCount }` result.
    listSendInboxes: async (...args: unknown[]) => {
      const result = await listSendInboxes(...args)
      return Array.isArray(result)
        ? { inboxes: result, resolvedInboxCount: result.length }
        : result
    },
    listHeadPendingInboxes: (...args: unknown[]) =>
      listHeadPendingInboxes(...args),
  },
  flowService: {
    estimateStartNodeMessages: (...args: unknown[]) =>
      estimateStartNodeMessages(...args),
  },
  bookSends: (...args: unknown[]) => bookSends(...args),
  // The real service always reports the past-due claims (none unless a test says).
  claimInFlight: async (...args: unknown[]) => ({
    expiredJobIds: [],
    ...(await claimInFlight(...args)),
  }),
  releaseInFlight: (...args: unknown[]) => releaseInFlight(...args),
  renewInFlight: (...args: unknown[]) => renewInFlight(...args),
  listDrainedInboxIds: (...args: unknown[]) => listDrainedInboxIds(...args),
  markInboxesDrained: (...args: unknown[]) => markInboxesDrained(...args),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  isStatementTimeoutError: (error: unknown) =>
    (error as { code?: string } | null)?.code === "57014",
}))

vi.mock("@chatbotx.io/database/partials", async () =>
  vi.importActual("@chatbotx.io/database/partials"),
)

vi.mock("@chatbotx.io/flow-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/flow-config")>()),
  BUTTON_LABEL_MAX: 64,
  COMMON_BUTTON_LABEL_MAX: 20,
  BROADCAST_PAYLOAD_TYPE: "broadcast",
}))

vi.mock("@chatbotx.io/worker-config", async () => ({
  broadcastContactSendJobId: (
    await vi.importActual<typeof import("@chatbotx.io/worker-config")>(
      "@chatbotx.io/worker-config",
    )
  ).broadcastContactSendJobId,
  BROADCAST_SEND_PRIORITY: 5,
  chatQueue: {
    add: (...args: unknown[]) => chatAddSpy(...args),
    toKey: (id: string) => `chat:${id}`,
    client: Promise.resolve({ hmget: (...args: unknown[]) => hmget(...args) }),
  },
  integrationQueue: {
    add: (...args: unknown[]) => integrationAddSpy(...args),
    toKey: (id: string) => `integration:${id}`,
    client: Promise.resolve({ hmget: (...args: unknown[]) => hmget(...args) }),
  },
  ChatJobAction: {
    sendWhatsappTemplateMessage: "sendWhatsappTemplateMessage",
    sendMessengerTemplateMessage: "sendMessengerTemplateMessage",
  },
  IntegrationJobAction: {
    sendFlow: "sendFlow",
  },
  ScheduleJobData: {
    sendBroadcast: "sendBroadcast",
  },
  scheduleQueue: {
    add: (...args: unknown[]) => scheduleAddSpy(...args),
  },
}))

// The gate module drags the whole send chain in; only its reason string is read
// here (the real value is pinned by sms-opt-in-gate.test.ts).
vi.mock("../src/chat/handlers/sms-opt-in-gate", () => ({
  SMS_NOT_OPTED_IN_REASON: "Skipped \u2013 not opted in to SMS",
}))

vi.mock("../src/env", () => ({ env: workerEnv }))

vi.mock("../src/lib/logger", () => ({
  logger: {
    info: (...args: unknown[]) => loggerInfoSpy(...args),
    debug: (...args: unknown[]) => loggerDebugSpy(...args),
    warn: vi.fn(),
    error: (...args: unknown[]) => loggerErrorSpy(...args),
  },
}))

const { processBroadcastContacts } = await import(
  "../src/schedule/handlers/process-broadcast-contacts"
)

// ── helpers ───────────────────────────────────────────────────────────────────
const BROADCAST_ID = "broadcast-1"
const WORKSPACE_ID = "workspace-1"

const makeConversation = (id = "conv-1", contactId = "contact-1") => ({
  id,
  contactId,
  workspaceId: WORKSPACE_ID,
})

const makeContactInbox = (id = "ci-1", inboxId = "inbox-1") => ({
  id,
  inboxId,
})

const makeContactOnBroadcast = (overrides: Record<string, unknown> = {}) => ({
  broadcastId: BROADCAST_ID,
  contactId: "contact-1",
  contactInboxId: "ci-1",
  conversationId: "conv-1",
  sent: false,
  conversation: makeConversation(),
  contactInbox: makeContactInbox(),
  ...overrides,
})

const makeBroadcast = (overrides: Record<string, unknown> = {}) => ({
  id: BROADCAST_ID,
  workspaceId: WORKSPACE_ID,
  name: "Broadcast",
  status: "sending",
  flowId: null as string | null,
  templateId: null as string | null,
  channel: null as string | null,
  templateData: null as unknown,
  resumeCount: 0,
  targetMode: "channel" as string,
  targets: [] as {
    inboxId: string
    flowId?: string | null
    templateId: string | null
    templateData: unknown
  }[],
  sendRatePerMinute: null as number | null,
  ...overrides,
})

// ── setup ─────────────────────────────────────────────────────────────────────
beforeEach(() => {
  markContactFailedCalls.length = 0
  blockedOwnerGuardBlocked.blocked = false
  vi.clearAllMocks()
  listSendableById.mockResolvedValue([])
  listPendingRecipients.mockResolvedValue([])
  listHeadPendingInboxes.mockReset()
  listHeadPendingInboxes.mockResolvedValue({ inboxIds: [], isComplete: false })
  markContactFailedSpy.mockResolvedValue(undefined)
  chatAddSpy.mockResolvedValue(undefined)
  integrationAddSpy.mockResolvedValue(undefined)
  scheduleAddSpy.mockResolvedValue(undefined)
  markHandoffCompleted.mockReset()
  markHandoffCompleted.mockResolvedValue(true)
  markContactSentIfSending.mockReset()
  markContactSentIfSending.mockResolvedValue(undefined)
  claimDispatchWindow.mockReset()
  claimDispatchWindow.mockResolvedValue(true)
  workerEnv.BROADCAST_SPREAD_SENDS = undefined
  // Pacing that never limits: one inbox, unlimited room, every recipient due now.
  listSendInboxes.mockReset()
  listSendInboxes.mockResolvedValue([
    { inboxId: "inbox-1", channel: "messenger" },
  ])
  estimateStartNodeMessages.mockReset()
  estimateStartNodeMessages.mockResolvedValue(1)
  bookSends.mockReset()
  bookSends.mockImplementation(async ({ weights }: { weights: number[] }) => ({
    paused: false,
    delaysMs: weights.map(() => 0),
  }))
  claimInFlight.mockReset()
  claimInFlight.mockImplementation(
    async ({ claims }: { claims: unknown[] }) => ({
      granted: claims.length,
      room: Number.POSITIVE_INFINITY,
      activeSources: 0,
      paused: false,
      expiredJobIds: [],
    }),
  )
  releaseInFlight.mockReset()
  releaseInFlight.mockResolvedValue(undefined)
  renewInFlight.mockReset()
  renewInFlight.mockResolvedValue(undefined)
  hmget.mockReset()
  hmget.mockResolvedValue(QUEUED_JOB_FIELDS)
  listDrainedInboxIds.mockReset()
  listDrainedInboxIds.mockResolvedValue([])
  markInboxesDrained.mockReset()
  markInboxesDrained.mockResolvedValue(undefined)
})

// ── tests ─────────────────────────────────────────────────────────────────────
describe("processBroadcastContacts", () => {
  describe("no broadcasts in 'sending' status", () => {
    test("returns { processed: 0 } without any db updates or queue adds", async () => {
      listSendableById.mockResolvedValue([])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(markContactFailedCalls).toHaveLength(0)
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(integrationAddSpy).not.toHaveBeenCalled()
    })
  })

  // AGENTS.md invariant 15: a workspace-scoped worker must keep its
  // blocked-owner guard. The refactor moved every db.* call behind
  // broadcastService, so this pins that the guard still runs — and still runs
  // on the broadcast's workspaceId, before any recipient is fetched.
  describe("blocked-owner guard", () => {
    test("still gates on the broadcast workspaceId before fetching recipients", async () => {
      listSendableById.mockResolvedValue([makeBroadcast()])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(blockedOwnerGuard).toHaveBeenCalledWith("workspace-1")
    })

    test("returns { processed: 0 } and enqueues nothing when the owner is blocked", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])
      // A blocked owner makes the guard swallow the callback, so
      // isBlockedWorkspace resolves true.
      blockedOwnerGuardBlocked.blocked = true

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(listPendingRecipients).not.toHaveBeenCalled()
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(markContactFailedCalls).toHaveLength(0)
    })
  })

  describe("broadcast has no unsent contacts", () => {
    test("stamps hand-off completion instead of a terminal status and returns processed: 0", async () => {
      listSendableById.mockResolvedValue([makeBroadcast()])
      listPendingRecipients.mockResolvedValue([])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(markHandoffCompleted).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
      expect(markContactFailedCalls).toHaveLength(0)
      expect(chatAddSpy).not.toHaveBeenCalled()
    })
  })

  describe("broadcast with flowId", () => {
    test("enqueues integrationQueue sendFlow with correct payload", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).toHaveBeenCalledTimes(1)
      expect(integrationAddSpy).toHaveBeenCalledWith(
        "sendFlow",
        expect.objectContaining({
          type: "sendFlow",
          data: expect.objectContaining({
            flowId: "flow-1",
            conversationId: "conv-1",
            contactInboxId: "ci-1",
            // The flow stop/resume guard's ONE authoritative marker (fix
            // round 1) — only this, the producer's first dispatch, may set it.
            initialBroadcastDispatch: true,
            metadata: expect.objectContaining({
              type: "broadcast",
              broadcastId: BROADCAST_ID,
            }),
          }),
        }),
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-flow-r0",
          // Below unprioritized live traffic, so comment replies go first.
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      )
    })

    test("does not call chatQueue when only flowId is set", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).not.toHaveBeenCalled()
    })

    test.each([
      "instagram",
      "telegram",
      "tiktok",
    ] as const)("enqueues %s flow broadcasts through the integration queue only", async (channel) => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ flowId: "flow-1", channel }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).toHaveBeenCalledWith(
        "sendFlow",
        expect.objectContaining({
          type: "sendFlow",
          data: expect.objectContaining({
            flowId: "flow-1",
            contactInboxId: "ci-1",
          }),
        }),
        expect.any(Object),
      )
      expect(chatAddSpy).not.toHaveBeenCalled()
    })
  })

  describe("broadcast with templateId on non-messenger channel", () => {
    test("enqueues chatQueue sendWhatsappTemplateMessage with correct payload", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          templateData: { components: [] },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledTimes(1)
      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendWhatsappTemplateMessage",
        expect.objectContaining({
          type: "sendWhatsappTemplateMessage",
          data: expect.objectContaining({
            templateId: "tmpl-1",
            broadcastId: BROADCAST_ID,
            templateData: { components: [] },
            metadata: expect.objectContaining({
              type: "broadcast",
              broadcastId: BROADCAST_ID,
            }),
          }),
        }),
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r0",
          // Below unprioritized live traffic, so comment replies go first.
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      )
    })
  })

  describe("stored button bindings on the WhatsApp channel", () => {
    const buttons = [{ id: "b1", label: "Go", flowId: "flow-1" }]

    test("keeps the bindings out of the template params the job sends", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          templateData: { body: ["Ann"], buttons },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      const [, job] = chatAddSpy.mock.calls[0] as [
        string,
        { data: Record<string, unknown> },
      ]
      expect(job.data.templateData).toEqual({ body: ["Ann"] })
      expect(job.data).not.toHaveProperty("buttons")
    })

    test("sends no params when only bindings were stored, so the template's defaults apply", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          templateData: { buttons },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      const [, job] = chatAddSpy.mock.calls[0] as [
        string,
        { data: { templateData: unknown } },
      ]
      expect(job.data.templateData).toBeUndefined()
    })

    test("strips the bindings of a page's own template in a multi-page broadcast", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              templateId: "template-a",
              templateData: { buttons },
            },
            {
              inboxId: "inbox-b",
              templateId: "template-b",
              templateData: { body: ["B"], buttons },
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactId: "contact-a",
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
        makeContactOnBroadcast({
          contactId: "contact-b",
          contactInbox: makeContactInbox("ci-b", "inbox-b"),
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      const sent = chatAddSpy.mock.calls.map(
        ([, job]) =>
          (job as { data: { templateId: string; templateData: unknown } }).data,
      )
      expect(sent).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            templateId: "template-a",
            templateData: undefined,
          }),
          expect.objectContaining({
            templateId: "template-b",
            templateData: { body: ["B"] },
          }),
        ]),
      )
    })
  })

  describe("broadcast with a payment request on the WhatsApp channel", () => {
    test("hands the stored payment request to every recipient's job unchanged", async () => {
      const templateData = {
        button: [
          {
            sub_type: "payment_request",
            index: 0,
            payment_request: { method: "pix", code: "{{pix_code}}" },
          },
        ],
      }
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          templateData: { ...templateData, buttons: [] },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendWhatsappTemplateMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            templateData: expect.objectContaining(templateData),
          }),
        }),
        expect.anything(),
      )
    })
  })

  describe("broadcast with templateId on messenger channel", () => {
    test("enqueues chatQueue sendMessengerTemplateMessage", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-messenger",
          channel: "messenger",
          templateData: { text: "Hello" },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledTimes(1)
      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendMessengerTemplateMessage",
        expect.objectContaining({ type: "sendMessengerTemplateMessage" }),
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      )
    })

    test("separates buttons from templateData so job receives correct shapes", async () => {
      const buttons = [{ id: "b1", label: "Yes", flowId: "flow-btn" }]
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-messenger",
          channel: "messenger",
          templateData: { text: "Pick one", buttons },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      const callArgs = chatAddSpy.mock.calls[0] as [
        string,
        { data: { templateData: unknown; buttons: unknown } },
      ]
      const { data } = callArgs[1]
      expect(data.buttons).toEqual(buttons)
      expect(data.templateData).toEqual({ text: "Pick one" })
    })

    test("templateData is undefined when no non-button fields are present", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-messenger",
          channel: "messenger",
          templateData: { buttons: [{ id: "b1", label: "Yes" }] },
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      const callArgs = chatAddSpy.mock.calls[0] as [
        string,
        { data: { templateData: unknown } },
      ]
      expect(callArgs[1].data.templateData).toBeUndefined()
    })
  })

  describe("successful contact processing", () => {
    test("scopes broadcast lookup when broadcastId is provided", async () => {
      listSendableById.mockResolvedValue([])

      await processBroadcastContacts("broadcast-filter")

      // The status/deletedAt predicates now live inside
      // broadcastService.listSendableById (pinned in
      // packages/business/__tests__/broadcast-service-prepare.test.ts); the
      // handler's job is to scope the lookup to the requested broadcast.
      expect(listSendableById).toHaveBeenCalledWith({
        broadcastId: "broadcast-filter",
      })
    })

    test("fetches only unsent contacts that are not terminal-failed", async () => {
      listSendableById.mockResolvedValue([makeBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      // The sent/failedAt predicates and the conversation/contactInbox
      // relations now live inside broadcastService.listPendingRecipients
      // (pinned in packages/business/__tests__/broadcast-service-prepare.test.ts);
      // the handler must still page at the 500-row rate limit.
      expect(listPendingRecipients).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
        limit: 500,
      })
    })

    test("uses the broadcast's own sendRatePerMinute as the batch limit when set", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ sendRatePerMinute: 42 }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(listPendingRecipients).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
        limit: 42,
      })
    })

    test("judges fetchedFull against the broadcast's own sendRatePerMinute, not the 500 default", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          sendRatePerMinute: 3,
        }),
      ])
      listPendingRecipients.mockResolvedValue(
        Array.from({ length: 3 }, (_, index) =>
          makeContactOnBroadcast({
            contactId: `contact-${index}`,
            contactInboxId: `ci-${index}`,
          }),
        ),
      )

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 3 })
      // A full batch at the custom rate keeps driving via the cron, exactly
      // like a full 500-row batch does at the default rate.
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test("stamps hand-off completion for a partial batch below the custom sendRatePerMinute", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          sendRatePerMinute: 3,
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markHandoffCompleted).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
    })

    test("marks contactOnBroadcast sent via markContactSentIfSending after queue add (guard-vs-producer race: the service's own EXISTS guard — not a caller-side status check — is what keeps a stopped broadcast's row from resurrecting)", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 1 })
      expect(markContactSentIfSending).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
        contactId: "contact-1",
      })
      // The sent flag goes through the conditional service call above — the
      // handler never marks this recipient failed.
      expect(markContactFailedCalls).toHaveLength(0)
    })

    test("processes multiple contacts in the scoped broadcast and returns total count", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "t-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast(),
        makeContactOnBroadcast({
          contactId: "contact-2",
          contactInboxId: "ci-2",
        }),
        makeContactOnBroadcast({
          contactId: "contact-3",
          contactInboxId: "ci-3",
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 3 })
    })

    test("does not requeue or finalize on full batch because cron drives the next batch", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue(
        Array.from({ length: 500 }, (_, index) =>
          makeContactOnBroadcast({
            contactId: `contact-${index}`,
            contactInboxId: `ci-${index}`,
          }),
        ),
      )

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 500 })
      expect(scheduleAddSpy).not.toHaveBeenCalled()
      // The handler never promotes the broadcast to a terminal "sent" status;
      // only the hand-off stamp is written. `broadcastService` exposes no
      // status-setting method to this handler, so the only writes it can make
      // are the hand-off stamp, the per-contact sent flag, and markContactFailed.
      expect(markContactFailedSpy).not.toHaveBeenCalled()
    })

    test("stamps hand-off completion for a partial batch with no retryable error", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(scheduleAddSpy).not.toHaveBeenCalled()
      expect(markHandoffCompleted).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
      // The handler never promotes the broadcast to a terminal "sent" status;
      // only the hand-off stamp is written. `broadcastService` exposes no
      // status-setting method to this handler, so the only writes it can make
      // are the hand-off stamp, the per-contact sent flag, and markContactFailed.
      expect(markContactFailedSpy).not.toHaveBeenCalled()
    })
  })

  describe("error handling inside per-contact processing", () => {
    test("throws when queue.add fails so BullMQ can retry and does not mark failedAt", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      const error = new Error("queue unavailable")
      chatAddSpy.mockRejectedValueOnce(error)

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "queue unavailable",
      )

      expect(loggerErrorSpy).toHaveBeenCalledTimes(1)
      expect(markContactFailedSpy).not.toHaveBeenCalled()
    })

    test("throws when markContactSentIfSending fails after enqueue and does not mark failedAt", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      markContactSentIfSending.mockRejectedValueOnce(
        new Error("database unavailable"),
      )

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "database unavailable",
      )

      expect(chatAddSpy).toHaveBeenCalledTimes(1)
      expect(markContactFailedSpy).not.toHaveBeenCalled()
    })

    test("marks invalid flow contact failed without throwing or enqueueing", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({ conversationId: "" }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(markContactFailedCalls).toContainEqual({
        broadcastId: BROADCAST_ID,
        contactId: "contact-1",
        reason: "missing conversation for flow send",
      })
    })

    test("sends each contact with the template chosen for its own page", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              templateId: "template-a",
              templateData: { body: ["A"] },
            },
            {
              inboxId: "inbox-b",
              templateId: "template-b",
              templateData: { body: ["B"] },
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactId: "contact-a",
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
        makeContactOnBroadcast({
          contactId: "contact-b",
          contactInbox: makeContactInbox("ci-b", "inbox-b"),
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 2 })
      expect(chatAddSpy).toHaveBeenCalledTimes(2)
      const payloads = chatAddSpy.mock.calls.map(
        (call) => (call[1] as { data: Record<string, unknown> }).data,
      )
      expect(payloads).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            templateId: "template-a",
            templateData: { body: ["A"] },
            contactInbox: expect.objectContaining({ inboxId: "inbox-a" }),
          }),
          expect.objectContaining({
            templateId: "template-b",
            templateData: { body: ["B"] },
            contactInbox: expect.objectContaining({ inboxId: "inbox-b" }),
          }),
        ]),
      )
      expect(markContactFailedCalls).toHaveLength(0)
    })

    test("separates per-page Messenger buttons from the target's template params", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "messenger",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              templateId: "template-a",
              templateData: {
                body: ["A"],
                buttons: [{ id: "b1", label: "Go", flowId: "flow-1" }],
              },
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendMessengerTemplateMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            templateId: "template-a",
            templateData: { body: ["A"] },
            buttons: [{ id: "b1", label: "Go", flowId: "flow-1" }],
          }),
        }),
        expect.anything(),
      )
    })

    test("hands a page's bindings to the Messenger job when it stored no params", async () => {
      const buttons = [{ id: "b1", label: "Go", flowId: "flow-1" }]
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "messenger",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              templateId: "template-a",
              templateData: { buttons },
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendMessengerTemplateMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            templateId: "template-a",
            templateData: undefined,
            buttons,
          }),
        }),
        expect.anything(),
      )
    })

    test("marks a contact failed when its page has no template in a multi-page broadcast", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              templateId: "template-a",
              templateData: null,
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactId: "contact-other",
          contactInbox: makeContactInbox("ci-x", "inbox-other"),
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(markContactSentIfSending).not.toHaveBeenCalled()
      expect(markContactFailedCalls).toHaveLength(1)
      expect(markContactFailedCalls[0].reason).toBe(
        "no template selected for the contact's page",
      )
    })

    test("fails every contact of a targets-mode broadcast whose target rows are gone, without touching legacy columns", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          templateId: "stale-legacy",
          templateData: { body: ["stale"] },
          targets: [],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(markContactFailedCalls[0].reason).toBe(
        "no template selected for the contact's page",
      )
    })

    test("runs each page's own flow in a targets-mode flow broadcast", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              flowId: "flow-a",
              templateId: null,
              templateData: null,
            },
            {
              inboxId: "inbox-b",
              flowId: "flow-b",
              templateId: null,
              templateData: null,
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactId: "contact-a",
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
        makeContactOnBroadcast({
          contactId: "contact-b",
          contactInbox: makeContactInbox("ci-b", "inbox-b"),
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 2 })
      const flowIds = integrationAddSpy.mock.calls.map(
        (call) => (call[1] as { data: { flowId: string } }).data.flowId,
      )
      expect(flowIds).toEqual(expect.arrayContaining(["flow-a", "flow-b"]))
      expect(chatAddSpy).not.toHaveBeenCalled()
    })

    test("fails a contact whose page lost its flow (deleted → set null) instead of marking it sent", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          targetMode: "targets",
          targets: [
            {
              inboxId: "inbox-a",
              flowId: null,
              templateId: null,
              templateData: null,
            },
          ],
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: makeContactInbox("ci-a", "inbox-a"),
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(markContactSentIfSending).not.toHaveBeenCalled()
      expect(markContactFailedCalls[0].reason).toBe(
        "no flow or template selected for the contact's page",
      )
    })

    test("keeps the legacy single-template path when the broadcast has no targets", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel: "whatsapp",
          templateId: "legacy-template",
          templateData: { body: ["legacy"] },
        }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: makeContactInbox("ci-a", "inbox-any"),
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendWhatsappTemplateMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            templateId: "legacy-template",
            templateData: { body: ["legacy"] },
          }),
        }),
        expect.anything(),
      )
    })

    test("marks invalid template contact failed without throwing or enqueueing", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({ conversation: null }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(markContactFailedCalls).toContainEqual({
        broadcastId: BROADCAST_ID,
        contactId: "contact-1",
        reason: "missing conversation/contactInbox for template send",
      })
    })

    test("throws when marking invalid contact failed hits a database error", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({ conversationId: "" }),
      ])
      markContactFailedSpy.mockRejectedValueOnce(
        new Error("database unavailable"),
      )

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "database unavailable",
      )

      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          err: expect.any(Error),
          broadcastId: BROADCAST_ID,
          contactId: expect.any(String),
          contactInboxId: expect.any(String),
        }),
        "Retryable error sending broadcast contact",
      )
    })

    // A BullMQ jobId containing ":" collides with Redis key namespacing and
    // silently breaks dedup — see the worker-development skill.
    test("every downstream jobId is free of the ':' Redis key separator", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ flowId: "flow-1", templateId: "tmpl-1" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      const jobIds = [...chatAddSpy.mock.calls, ...integrationAddSpy.mock.calls]
        .map((call) => (call[2] as { jobId?: string } | undefined)?.jobId)
        .filter((jobId): jobId is string => typeof jobId === "string")
      expect(jobIds.length).toBeGreaterThan(0)
      for (const jobId of jobIds) {
        expect(jobId).not.toContain(":")
      }
    })

    test("enqueues flow and template with distinct deterministic jobIds", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          flowId: "flow-1",
          templateId: "tmpl-1",
          channel: "whatsapp",
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).toHaveBeenCalledWith(
        "sendFlow",
        expect.anything(),
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-flow-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      )
      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendWhatsappTemplateMessage",
        expect.anything(),
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      )
    })

    test("retries both flow and template with the same deterministic jobIds", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          flowId: "flow-1",
          templateId: "tmpl-1",
          channel: "whatsapp",
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])
      markContactSentIfSending
        .mockRejectedValueOnce(new Error("database unavailable"))
        .mockResolvedValue(undefined)

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "database unavailable",
      )
      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).toHaveBeenCalledTimes(2)
      expect(chatAddSpy).toHaveBeenCalledTimes(2)
      expect(integrationAddSpy.mock.calls.map((call) => call[2])).toEqual([
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-flow-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-flow-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      ])
      expect(chatAddSpy.mock.calls.map((call) => call[2])).toEqual([
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
        {
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r0",
          priority: 5,
          removeOnComplete: { age: 3600, count: 100_000 },
        },
      ])
    })
  })

  describe("hand-off completion", () => {
    test("does not stamp hand-off when a batch throws part-way (reconcile re-drives it)", async () => {
      // Same fixture and queue spy as the existing "Retryable error" test in this file.
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])
      chatAddSpy.mockRejectedValueOnce(new Error("queue unavailable"))

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "queue unavailable",
      )

      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })
  })

  describe("stop/resume protocol: epoch-suffixed jobIds", () => {
    // Protocol case "stop -> resume before hand-off": resumeSending bumps
    // resumeCount, so the resumed run's downstream jobIds use a new epoch
    // and never collide with a completed job from the pre-stop epoch that
    // may still be sitting in the queue's 1h removeOnComplete retention
    // window (see broadcastContactSendJobId's comment in @chatbotx.io/worker-config).
    test("suffixes downstream jobIds with the broadcast row's resumeCount", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          flowId: "flow-1",
          templateId: "tmpl-1",
          channel: "whatsapp",
          resumeCount: 2,
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).toHaveBeenCalledWith(
        "sendFlow",
        expect.anything(),
        expect.objectContaining({
          jobId: "broadcast-send-contact-broadcast-1-contact-1-flow-r2",
        }),
      )
      expect(chatAddSpy).toHaveBeenCalledWith(
        "sendWhatsappTemplateMessage",
        expect.anything(),
        expect.objectContaining({
          jobId: "broadcast-send-contact-broadcast-1-contact-1-template-r2",
        }),
      )
    })

    test("a second resume (resumeCount goes 0 -> 1 -> 2) produces a third, still-distinct jobId epoch", async () => {
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      for (const resumeCount of [0, 1, 2]) {
        listSendableById.mockResolvedValue([
          makeBroadcast({
            templateId: "tmpl-1",
            channel: "whatsapp",
            resumeCount,
          }),
        ])
        await processBroadcastContacts(BROADCAST_ID)
      }

      const jobIds = chatAddSpy.mock.calls.map(
        (call) => (call[2] as { jobId: string }).jobId,
      )
      expect(jobIds).toEqual([
        "broadcast-send-contact-broadcast-1-contact-1-template-r0",
        "broadcast-send-contact-broadcast-1-contact-1-template-r1",
        "broadcast-send-contact-broadcast-1-contact-1-template-r2",
      ])
      expect(new Set(jobIds).size).toBe(3)
    })
  })

  describe("dispatch window lease (D2)", () => {
    test("claims the lease before fetching recipients", async () => {
      listSendableById.mockResolvedValue([makeBroadcast()])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(claimDispatchWindow).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
      expect(claimDispatchWindow.mock.invocationCallOrder[0]).toBeLessThan(
        listPendingRecipients.mock.invocationCallOrder[0],
      )
    })

    test("a refused claim hands off nothing: no fetch, no enqueue, no hand-off stamp, processed 0", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      claimDispatchWindow.mockResolvedValue(false)

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 0 })
      expect(listPendingRecipients).not.toHaveBeenCalled()
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(markHandoffCompleted).not.toHaveBeenCalled()
      expect(markContactFailedCalls).toHaveLength(0)
    })

    test("logs the refusal at debug level", async () => {
      listSendableById.mockResolvedValue([makeBroadcast()])
      claimDispatchWindow.mockResolvedValue(false)

      await processBroadcastContacts(BROADCAST_ID)

      expect(loggerDebugSpy).toHaveBeenCalledWith(
        expect.objectContaining({ broadcastId: BROADCAST_ID }),
        expect.stringContaining("dispatch window"),
      )
    })

    test("a granted claim runs the hand-off exactly as before", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({ templateId: "tmpl-1", channel: "whatsapp" }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])
      claimDispatchWindow.mockResolvedValue(true)

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 1 })
      expect(chatAddSpy).toHaveBeenCalledTimes(1)
      expect(markHandoffCompleted).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
    })
  })

  describe("bounded hand-off concurrency", () => {
    test("hands off 1000 recipients, never exceeding 100 in-flight markContactSentIfSending calls", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          sendRatePerMinute: 1000,
        }),
      ])
      listPendingRecipients.mockResolvedValue(
        Array.from({ length: 1000 }, (_, index) =>
          makeContactOnBroadcast({
            contactId: `contact-${index}`,
            contactInboxId: `ci-${index}`,
            conversation: makeConversation(`conv-${index}`, `contact-${index}`),
            contactInbox: makeContactInbox(`ci-${index}`, "inbox-1"),
          }),
        ),
      )

      let inFlight = 0
      let maxInFlight = 0
      markContactSentIfSending.mockImplementation(async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        // Yield so overlapping calls can actually race.
        await new Promise((resolve) => setTimeout(resolve, 0))
        inFlight--
      })

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 1000 })
      expect(markContactSentIfSending).toHaveBeenCalledTimes(1000)
      expect(maxInFlight).toBeLessThanOrEqual(100)
      // Deterministic with 1000 recipients and a concurrency cap of 100: the
      // worker pool always saturates. Pins the exact value so a silent
      // change to BROADCAST_HANDOFF_CONCURRENCY fails this test.
      expect(maxInFlight).toBe(100)
    })

    test("one rejected recipient still lets the other 999 through before the batch error is re-thrown", async () => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          templateId: "tmpl-1",
          channel: "whatsapp",
          sendRatePerMinute: 1000,
        }),
      ])
      const recipients = Array.from({ length: 1000 }, (_, index) =>
        makeContactOnBroadcast({
          contactId: `contact-${index}`,
          contactInboxId: `ci-${index}`,
          conversation: makeConversation(`conv-${index}`, `contact-${index}`),
          contactInbox: makeContactInbox(`ci-${index}`, "inbox-1"),
        }),
      )
      listPendingRecipients.mockResolvedValue(recipients)

      markContactSentIfSending.mockImplementation(
        (input: { contactId: string }) => {
          if (input.contactId === "contact-500") {
            throw new Error("transient failure")
          }
          return Promise.resolve()
        },
      )

      await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
        "transient failure",
      )

      // The other 999 recipients were still handed off and marked sent.
      expect(markContactSentIfSending).toHaveBeenCalledTimes(1000)
      expect(chatAddSpy).toHaveBeenCalledTimes(1000)
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test("an invalid recipient is marked failed without incrementing processed, alongside a bounded hand-off", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({ conversationId: "" }),
        makeContactOnBroadcast({
          contactId: "contact-valid",
          contactInboxId: "ci-valid",
        }),
      ])

      const result = await processBroadcastContacts(BROADCAST_ID)

      expect(result).toEqual({ processed: 1 })
      expect(markContactFailedCalls).toContainEqual({
        broadcastId: BROADCAST_ID,
        contactId: "contact-1",
        reason: "missing conversation for flow send",
      })
      expect(integrationAddSpy).toHaveBeenCalledTimes(1)
    })
  })

  describe("channel coverage (3.9): rate + lease apply before any channel branch", () => {
    const broadcastChannels = broadcastChannelCapabilities.map(
      (capability) => capability.channel,
    )

    test.each(
      broadcastChannels,
    )("applies the batch limit and claims the lease before the %s channel branch", async (channel) => {
      listSendableById.mockResolvedValue([
        makeBroadcast({
          channel,
          flowId: "flow-1",
          sendRatePerMinute: 17,
        }),
      ])
      listPendingRecipients.mockResolvedValue([makeContactOnBroadcast()])

      await processBroadcastContacts(BROADCAST_ID)

      expect(claimDispatchWindow).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
      })
      expect(listPendingRecipients).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
        limit: 17,
      })
      expect(claimDispatchWindow.mock.invocationCallOrder[0]).toBeLessThan(
        listPendingRecipients.mock.invocationCallOrder[0],
      )
    })

    test("a refused lease skips every channel's hand-off identically", async () => {
      claimDispatchWindow.mockResolvedValue(false)

      for (const channel of broadcastChannels) {
        listSendableById.mockResolvedValue([
          makeBroadcast({ channel, flowId: "flow-1" }),
        ])

        const result = await processBroadcastContacts(BROADCAST_ID)

        expect(result).toEqual({ processed: 0 })
      }

      expect(listPendingRecipients).not.toHaveBeenCalled()
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(integrationAddSpy).not.toHaveBeenCalled()
    })
  })

  describe("SMS consent", () => {
    test("non-opted-in SMS recipient is marked skipped and not enqueued", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: { ...makeContactInbox(), channel: "sms" },
          contact: { smsOptIn: false },
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markContactFailedCalls).toEqual([
        {
          broadcastId: BROADCAST_ID,
          contactId: "contact-1",
          reason: "Skipped \u2013 not opted in to SMS",
        },
      ])
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(chatAddSpy).not.toHaveBeenCalled()
    })

    test("an opted-in SMS recipient is enqueued", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: { ...makeContactInbox(), channel: "sms" },
          contact: { smsOptIn: true },
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markContactFailedCalls).toHaveLength(0)
      expect(integrationAddSpy).toHaveBeenCalledTimes(1)
    })

    test("another channel is never gated on consent", async () => {
      listSendableById.mockResolvedValue([makeBroadcast({ flowId: "flow-1" })])
      listPendingRecipients.mockResolvedValue([
        makeContactOnBroadcast({
          contactInbox: { ...makeContactInbox(), channel: "messenger" },
          contact: { smsOptIn: false },
        }),
      ])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markContactFailedCalls).toHaveLength(0)
      expect(integrationAddSpy).toHaveBeenCalledTimes(1)
    })
  })
})

describe("pacing a batch per inbox", () => {
  type Pending = ReturnType<typeof makeContactOnBroadcast>
  const pendingRecipient = (inboxId: string, index: number): Pending =>
    makeContactOnBroadcast({
      contactId: `${inboxId}-contact-${index}`,
      contactInboxId: `${inboxId}-ci-${String(index).padStart(3, "0")}`,
      conversation: makeConversation(`conv-${inboxId}-${index}`),
      contactInbox: makeContactInbox(
        `${inboxId}-ci-${String(index).padStart(3, "0")}`,
        inboxId,
      ),
    })
  /** A fake pending table honouring the read filters of `listPendingRecipients`. */
  const seedPending = (
    rows: Pending[],
    isHandedOff: (row: Pending) => boolean = () => false,
  ) => {
    listPendingRecipients.mockImplementation(
      async (input: {
        limit: number
        inboxId?: string
        afterContactInboxId?: string
      }) =>
        rows
          .filter(
            (row) =>
              !isHandedOff(row) &&
              (!input.inboxId || row.contactInbox.inboxId === input.inboxId) &&
              (!input.afterContactInboxId ||
                row.contactInboxId > input.afterContactInboxId),
          )
          .slice(0, input.limit),
    )
    listHeadPendingInboxes.mockImplementation((input: { limit: number }) => {
      const head = rows.filter((row) => !isHandedOff(row)).slice(0, input.limit)
      return Promise.resolve({
        inboxIds: [...new Set(head.map((row) => row.contactInbox.inboxId))],
        isComplete: head.length < input.limit,
      })
    })
  }
  const inboxesOf = (...ids: string[]) =>
    ids.map((inboxId) => ({ inboxId, channel: "messenger" }))
  const rows = (inboxId: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      pendingRecipient(inboxId, index),
    )
  const flowBroadcast = (overrides: Record<string, unknown> = {}) =>
    makeBroadcast({ flowId: "flow-1", channel: "messenger", ...overrides })
  const jobId = (contactId: string) =>
    `broadcast-send-contact-${BROADCAST_ID}-${contactId}-flow-r0`
  const enqueuedContacts = () =>
    integrationAddSpy.mock.calls.map(
      ([, data]) =>
        (data as { data: { contactInboxId: string } }).data.contactInboxId,
    )
  const countByInbox = () => {
    const counts: Record<string, number> = {}
    for (const contactInboxId of enqueuedContacts()) {
      const inboxId = contactInboxId.split("-ci-")[0] ?? ""
      counts[inboxId] = (counts[inboxId] ?? 0) + 1
    }
    return counts
  }

  test("books each recipient, claims its job id and enqueues it with the booked delay and its inbox", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000)
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 2))
    estimateStartNodeMessages.mockResolvedValue(3)
    bookSends.mockResolvedValue({ paused: false, delaysMs: [0, 1500] })

    await processBroadcastContacts(BROADCAST_ID)

    expect(bookSends).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      channel: "messenger",
      sourceId: BROADCAST_ID,
      ratePerMinute: 500,
      weights: [3, 3],
    })
    expect(claimInFlight).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      channel: "messenger",
      sourceId: BROADCAST_ID,
      claims: [],
      expiredLimit: 200,
    })
    expect(claimInFlight).toHaveBeenLastCalledWith({
      inboxId: "inbox-1",
      channel: "messenger",
      sourceId: BROADCAST_ID,
      claims: [
        expect.objectContaining({
          jobId: jobId("inbox-1-contact-0"),
          startsInMs: 0,
        }),
        expect.objectContaining({
          jobId: jobId("inbox-1-contact-1"),
          startsInMs: 1500,
        }),
      ],
    })
    const [, data, options] = integrationAddSpy.mock.calls[1] ?? []
    expect(options).toMatchObject({
      jobId: jobId("inbox-1-contact-1"),
      delay: 1500,
    })
    expect(
      (data as { data: { metadata: unknown } }).data.metadata,
    ).toMatchObject({
      inboxId: "inbox-1",
      channel: "messenger",
      // What the job's start-of-job gate weighs.
      weight: 3,
    })
  })

  test("a job sent without pacing carries no claim, so the gate leaves it alone", async () => {
    workerEnv.BROADCAST_SPREAD_SENDS = "false"
    listSendableById.mockResolvedValue([flowBroadcast({ resumeCount: 4 })])
    seedPending(rows("inbox-1", 1))

    await processBroadcastContacts(BROADCAST_ID)

    const [, data] = integrationAddSpy.mock.calls[0] ?? []
    const metadata = (data as { data: { metadata: object } }).data.metadata
    expect(metadata).not.toHaveProperty("inboxId")
    expect(metadata).not.toHaveProperty("weight")
  })

  test("a template send weighs one message per recipient and asks no flow", async () => {
    listSendableById.mockResolvedValue([
      makeBroadcast({ templateId: "template-1", channel: "whatsapp" }),
    ])
    listSendInboxes.mockResolvedValue([
      { inboxId: "inbox-1", channel: "whatsapp" },
    ])
    seedPending(rows("inbox-1", 2))

    await processBroadcastContacts(BROADCAST_ID)

    expect(estimateStartNodeMessages).not.toHaveBeenCalled()
    expect(bookSends).toHaveBeenCalledWith(
      expect.objectContaining({ weights: [1, 1] }),
    )
  })

  test("reads once for a single inbox, like before pacing", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 3))

    await processBroadcastContacts(BROADCAST_ID)

    expect(listPendingRecipients).toHaveBeenCalledTimes(1)
    expect(listPendingRecipients).toHaveBeenCalledWith({
      broadcastId: BROADCAST_ID,
      limit: 500,
    })
  })

  test("hands the share of a drained inbox to the others over several rounds", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 30 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b", "c"))
    seedPending([...rows("a", 2), ...rows("b", 40), ...rows("c", 40)])

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual({ a: 2, b: 14, c: 14 })
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test.each([
    [0, { a: 4, b: 3, c: 3 }],
    [60_000, { a: 3, b: 4, c: 3 }],
    [120_000, { a: 3, b: 3, c: 4 }],
  ])("rotates the remainder by minute (now = %i)", async (now, expected) => {
    vi.spyOn(Date, "now").mockReturnValue(now)
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 10 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b", "c"))
    seedPending([...rows("a", 20), ...rows("b", 20), ...rows("c", 20)])

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual(expected)
  })

  test("limits what an inbox reads to its in-flight room and gives the rest to the others", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 20 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 50), ...rows("b", 50)])
    claimInFlight.mockImplementation(
      async ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) => ({
        granted: claims.length,
        room: inboxId === "a" ? 4 : 1000,
        activeSources: 1,
        paused: false,
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual({ a: 4, b: 16 })
  })

  describe("drained inboxes", () => {
    const epochRun = (resumeCount: number) => ({
      broadcastId: BROADCAST_ID,
      resumeCount,
    })

    test("remembers an inbox whose read came back empty, under the run's epoch", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ resumeCount: 2, sendRatePerMinute: 20 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      seedPending(rows("b", 40))

      await processBroadcastContacts(BROADCAST_ID)

      expect(listDrainedInboxIds).toHaveBeenCalledWith(epochRun(2))
      expect(markInboxesDrained).toHaveBeenCalledWith(epochRun(2), ["a"])
    })

    test("does not remember an inbox that still read recipients", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 20 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      seedPending([...rows("a", 2), ...rows("b", 40)])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markInboxesDrained).toHaveBeenCalledWith(epochRun(0), [])
    })

    test("skips a drained inbox on the next tick: no claim and no read for it", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 20 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      listDrainedInboxIds.mockResolvedValue(["a"])
      seedPending(rows("b", 40))

      await processBroadcastContacts(BROADCAST_ID)

      const claimedInboxes = claimInFlight.mock.calls.map(
        ([call]) => (call as { inboxId: string }).inboxId,
      )
      expect(claimedInboxes).not.toContain("a")
      expect(listPendingRecipients).toHaveBeenCalledWith(
        expect.objectContaining({ inboxId: "b" }),
      )
      expect(listPendingRecipients).not.toHaveBeenCalledWith(
        expect.objectContaining({ inboxId: "a" }),
      )
      expect(countByInbox()).toEqual({ b: 20 })
    })

    test("a skipped drained inbox counts as drained: the broadcast completes", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      listDrainedInboxIds.mockResolvedValue(["a", "b"])
      seedPending([])

      await processBroadcastContacts(BROADCAST_ID)

      expect(claimInFlight).not.toHaveBeenCalled()
      expect(markHandoffCompleted).toHaveBeenCalledTimes(1)
    })

    test("a recipient on a skipped inbox's page is still handed off by the stray read", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      listDrainedInboxIds.mockResolvedValue(["a", "b"])
      seedPending([pendingRecipient("gone", 0)])

      await processBroadcastContacts(BROADCAST_ID)

      expect(enqueuedContacts()).toEqual(["gone-ci-000"])
    })

    test("with several targeted inboxes and one connected, reads stay scoped and a disconnected inbox's recipient goes through the stray read", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue({
        inboxes: inboxesOf("a"),
        resolvedInboxCount: 2,
      })
      seedPending([...rows("a", 2), pendingRecipient("b", 0)])

      await processBroadcastContacts(BROADCAST_ID)

      expect(listPendingRecipients).toHaveBeenCalledWith(
        expect.objectContaining({ inboxId: "a" }),
      )
      expect(bookSends).toHaveBeenCalledTimes(1)
      expect(bookSends).toHaveBeenCalledWith(
        expect.objectContaining({ inboxId: "a", weights: [1, 1] }),
      )
      expect(enqueuedContacts().sort()).toEqual([
        "a-ci-000",
        "a-ci-001",
        "b-ci-000",
      ])
      expect(markHandoffCompleted).toHaveBeenCalled()
    })

    test("reads every inbox when the drained set cannot be read", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 20 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      listDrainedInboxIds.mockRejectedValue(new Error("redis down"))
      seedPending([...rows("a", 5), ...rows("b", 5)])

      await processBroadcastContacts(BROADCAST_ID)

      expect(countByInbox()).toEqual({ a: 5, b: 5 })
    })

    test("a failure to remember a drained inbox does not fail the tick", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      markInboxesDrained.mockRejectedValue(new Error("redis down"))
      seedPending(rows("b", 2))

      await expect(
        processBroadcastContacts(BROADCAST_ID),
      ).resolves.toBeDefined()
      expect(enqueuedContacts()).toHaveLength(2)
    })

    test("reads the set of the broadcast's current epoch only", async () => {
      listSendableById.mockResolvedValue([flowBroadcast({ resumeCount: 3 })])
      seedPending(rows("inbox-1", 1))

      await processBroadcastContacts(BROADCAST_ID)

      expect(listDrainedInboxIds).toHaveBeenCalledTimes(1)
      expect(listDrainedInboxIds).toHaveBeenCalledWith(epochRun(3))
    })
  })

  test("hands off a recipient outside every inbox once the inboxes ran dry", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 1), ...rows("b", 1), pendingRecipient("gone", 0)])

    await processBroadcastContacts(BROADCAST_ID)

    expect(enqueuedContacts().sort()).toEqual([
      "a-ci-000",
      "b-ci-000",
      "gone-ci-000",
    ])
    expect(listPendingRecipients).toHaveBeenLastCalledWith({
      broadcastId: BROADCAST_ID,
      limit: 500,
    })
    expect(markHandoffCompleted).toHaveBeenCalled()
  })

  test("keeps the broadcast open while strays beyond this tick's share remain", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 3 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 1), ...rows("b", 1), ...rows("gone", 3)])

    await processBroadcastContacts(BROADCAST_ID)

    expect(enqueuedContacts().sort()).toEqual([
      "a-ci-000",
      "b-ci-000",
      "gone-ci-000",
    ])
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("completes on a short last page", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 3))

    await processBroadcastContacts(BROADCAST_ID)

    expect(integrationAddSpy).toHaveBeenCalledTimes(3)
    expect(markHandoffCompleted).toHaveBeenCalledTimes(1)
  })

  test("does not complete after a full page", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 3 }),
    ])
    seedPending(rows("inbox-1", 3))

    await processBroadcastContacts(BROADCAST_ID)

    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("enqueues only the claimed prefix and keeps the rest pending", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 3))
    bookSends.mockResolvedValue({ paused: false, delaysMs: [0, 0, 0] })
    claimInFlight.mockImplementation(
      async ({ claims }: { claims: unknown[] }) => ({
        granted: Math.min(claims.length, 1),
        room: claims.length === 0 ? 3 : 0,
        activeSources: 1,
        paused: false,
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(enqueuedContacts()).toEqual(["inbox-1-ci-000"])
    expect(markContactSentIfSending).toHaveBeenCalledTimes(1)
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("enqueues only the booked prefix and keeps the rest pending", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 3))
    bookSends.mockResolvedValue({ paused: false, delaysMs: [0, 0] })

    await processBroadcastContacts(BROADCAST_ID)

    expect(enqueuedContacts()).toHaveLength(2)
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("releases the claim of a job that could not be added and retries the tick", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 2))
    integrationAddSpy
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("redis add failed"))

    await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
      "redis add failed",
    )

    expect(releaseInFlight).toHaveBeenCalledWith({
      inboxId: "inbox-1",
      channel: "messenger",
      jobIds: [jobId("inbox-1-contact-1")],
    })
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test.each([
    [
      "reading the room",
      () => claimInFlight.mockRejectedValue(new Error("down")),
    ],
    ["booking", () => bookSends.mockRejectedValue(new Error("down"))],
    [
      "claiming",
      () =>
        claimInFlight.mockImplementation(({ claims }: { claims: unknown[] }) =>
          claims.length > 0
            ? Promise.reject(new Error("down"))
            : Promise.resolve({ granted: 0, room: Number.POSITIVE_INFINITY }),
        ),
    ],
  ])("hands off nothing when Redis fails while %s", async (_, breakRedis) => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 2))
    breakRedis()

    await expect(processBroadcastContacts(BROADCAST_ID)).resolves.toEqual({
      processed: 0,
    })

    expect(integrationAddSpy).not.toHaveBeenCalled()
    expect(markContactSentIfSending).not.toHaveBeenCalled()
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("does not complete while an inbox with pending recipients is paused", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 2))
    bookSends.mockResolvedValue({ paused: true, delaysMs: [] })

    await processBroadcastContacts(BROADCAST_ID)

    expect(integrationAddSpy).not.toHaveBeenCalled()
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("removes the broadcast's demand from an inbox that has nothing left", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending([])

    await processBroadcastContacts(BROADCAST_ID)

    expect(bookSends).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: BROADCAST_ID, weights: [] }),
    )
    expect(markHandoffCompleted).toHaveBeenCalledTimes(1)
  })

  test("sends the page now without booking or claiming when the off switch is set", async () => {
    workerEnv.BROADCAST_SPREAD_SENDS = "false"
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 60 }),
    ])
    seedPending(rows("inbox-1", 2))

    await processBroadcastContacts(BROADCAST_ID)

    expect(listSendInboxes).not.toHaveBeenCalled()
    expect(bookSends).not.toHaveBeenCalled()
    expect(claimInFlight).not.toHaveBeenCalled()
    expect(
      integrationAddSpy.mock.calls.map(
        ([, , options]) => (options as { delay?: number }).delay,
      ),
    ).toEqual([undefined, undefined])
  })

  test("fails closed across inboxes and releases what the first inbox was granted", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 4 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 5), ...rows("b", 5)])
    bookSends.mockImplementation(
      ({ inboxId, weights }: { inboxId: string; weights: number[] }) =>
        inboxId === "b"
          ? Promise.reject(new Error("down"))
          : Promise.resolve({ paused: false, delaysMs: weights.map(() => 0) }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(integrationAddSpy).not.toHaveBeenCalled()
    expect(releaseInFlight).toHaveBeenCalledWith({
      inboxId: "a",
      channel: "messenger",
      jobIds: [jobId("a-contact-0"), jobId("a-contact-1")],
    })
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("never reads an inbox without room and does not complete while it has pending recipients", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 3), ...rows("b", 1)])
    claimInFlight.mockImplementation(
      async ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) => ({
        granted: claims.length,
        room: inboxId === "a" ? 0 : 1000,
        activeSources: 1,
        paused: false,
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual({ b: 1 })
    // Never read to send; only one existence read, to know it is pending.
    expect(
      listPendingRecipients.mock.calls.filter(
        ([input]) => input.inboxId === "a" && input.limit !== 1,
      ),
    ).toEqual([])
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test.each([
    ["full", { room: 0, paused: false }],
    ["paused", { room: 1000, paused: true }],
  ])("completes when the only inbox left is %s and has no pending recipients", async (_name, state) => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending(rows("b", 1))
    claimInFlight.mockImplementation(
      async ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) => ({
        granted: claims.length,
        activeSources: 1,
        ...(inboxId === "a" ? state : { room: 1000, paused: false }),
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual({ b: 1 })
    expect(markHandoffCompleted).toHaveBeenCalledTimes(1)
  })

  describe("past-due claims", () => {
    const queuedFlow = jobId("old-queued")
    const queuedTemplate = `broadcast-send-contact-${BROADCAST_ID}-old-template-template-r0`
    const readsOf = () =>
      claimInFlight.mock.calls.filter(
        ([input]) => (input as { claims: unknown[] }).claims.length === 0,
      )
    const ledger = (room: number, expiredJobIds: string[]) =>
      claimInFlight.mockImplementation(
        async ({ claims }: { claims: unknown[] }) => ({
          granted: claims.length,
          room,
          activeSources: 1,
          paused: false,
          expiredJobIds: claims.length === 0 ? expiredJobIds : [],
        }),
      )

    test("a send outage across several grace periods keeps the room at 0: queued jobs are renewed, nothing new is handed off", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending(rows("inbox-1", 5))
      ledger(0, [queuedFlow, queuedTemplate])
      hmget.mockResolvedValue(QUEUED_JOB_FIELDS)

      for (let tick = 0; tick < 3; tick++) {
        await processBroadcastContacts(BROADCAST_ID)
      }

      expect(renewInFlight).toHaveBeenCalledTimes(3)
      expect(renewInFlight).toHaveBeenLastCalledWith({
        inboxId: "inbox-1",
        channel: "messenger",
        jobIds: [queuedFlow, queuedTemplate],
      })
      expect(releaseInFlight).toHaveBeenCalledWith(
        expect.objectContaining({ jobIds: [] }),
      )
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(chatAddSpy).not.toHaveBeenCalled()
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test.each([
      ["finished", FINISHED_JOB_FIELDS],
      ["removed", MISSING_JOB_FIELDS],
    ])("a %s job's claim is released and the room is read again", async (_name, fields) => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending(rows("inbox-1", 1))
      ledger(1000, [queuedFlow])
      hmget.mockResolvedValue(fields)

      await processBroadcastContacts(BROADCAST_ID)

      expect(releaseInFlight).toHaveBeenCalledWith({
        inboxId: "inbox-1",
        channel: "messenger",
        jobIds: [queuedFlow],
      })
      expect(renewInFlight).toHaveBeenCalledWith(
        expect.objectContaining({ jobIds: [] }),
      )
      expect(readsOf()).toHaveLength(2)
      expect(readsOf()[1]?.[0]).toMatchObject({ expiredLimit: 0 })
      expect(integrationAddSpy).toHaveBeenCalledTimes(1)
    })

    test("each id is checked in the queue its id names", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending([])
      ledger(1000, [queuedFlow, queuedTemplate])

      await processBroadcastContacts(BROADCAST_ID)

      expect(hmget.mock.calls.map(([key]) => key)).toEqual([
        `integration:${queuedFlow}`,
        `chat:${queuedTemplate}`,
      ])
      expect(hmget).toHaveBeenCalledWith(
        expect.any(String),
        "finishedOn",
        "timestamp",
      )
    })

    test("a tick with nothing past due reads the room once and renews nothing", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending(rows("inbox-1", 1))

      await processBroadcastContacts(BROADCAST_ID)

      expect(readsOf()).toHaveLength(1)
      expect(hmget).not.toHaveBeenCalled()
      expect(renewInFlight).not.toHaveBeenCalled()
    })

    test("fails closed when a job's state cannot be read", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending(rows("inbox-1", 2))
      ledger(1000, [queuedFlow])
      hmget.mockRejectedValue(new Error("queue redis down"))

      await expect(processBroadcastContacts(BROADCAST_ID)).resolves.toEqual({
        processed: 0,
      })

      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(releaseInFlight).not.toHaveBeenCalled()
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test("a plain job hash is renewed, not released", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending([])
      ledger(0, [queuedFlow])
      hmget.mockResolvedValue(QUEUED_JOB_FIELDS)

      await processBroadcastContacts(BROADCAST_ID)

      expect(renewInFlight).toHaveBeenCalledWith(
        expect.objectContaining({ jobIds: [queuedFlow] }),
      )
      expect(releaseInFlight).toHaveBeenCalledWith(
        expect.objectContaining({ jobIds: [] }),
      )
    })

    test("reconciles at most the per-tick budget across the inboxes", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b", "c"))
      seedPending([])
      claimInFlight.mockImplementation(
        async ({
          claims,
          expiredLimit,
        }: {
          claims: unknown[]
          expiredLimit?: number
        }) => ({
          granted: claims.length,
          room: 1000,
          activeSources: 1,
          paused: false,
          expiredJobIds: Array.from(
            { length: expiredLimit ?? 0 },
            (_, index) => `broadcast-send-contact-x-c${index}-flow-r0`,
          ),
        }),
      )

      await processBroadcastContacts(BROADCAST_ID)

      const asked = claimInFlight.mock.calls
        .map(([input]) => (input as { expiredLimit?: number }).expiredLimit)
        .filter((limit) => limit !== undefined && limit > 0)
      expect(asked).toEqual([168, 166, 166])
    })

    test("fails closed when the renewal fails", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      seedPending(rows("inbox-1", 2))
      ledger(1000, [queuedFlow])
      renewInFlight.mockRejectedValue(new Error("down"))

      await processBroadcastContacts(BROADCAST_ID)

      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })
  })

  describe("a broadcast over many inboxes", () => {
    const MAX_LANES = 16
    const manyInboxes = Array.from(
      { length: 300 },
      (_, index) => `i${String(index).padStart(3, "0")}`,
    )
    const minute = (index: number) => index * 60_000
    const scopedReads = () =>
      listPendingRecipients.mock.calls.filter(
        ([input]) => (input as { inboxId?: string }).inboxId !== undefined,
      )
    const roomReads = () =>
      claimInFlight.mock.calls.filter(
        ([input]) => (input as { claims: unknown[] }).claims.length === 0,
      )

    test("works at most the lane cap per tick and every inbox gets its turn as the others drain", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      const handedOff = new Set<string>()
      seedPending(
        manyInboxes.flatMap((inboxId) => rows(inboxId, 2)),
        (row) => handedOff.has(row.contactInboxId),
      )
      statefulDrainedSet()

      for (let tick = 0; tick < 60 && handedOff.size < 600; tick++) {
        vi.spyOn(Date, "now").mockReturnValue(minute(tick))
        listPendingRecipients.mockClear()
        claimInFlight.mockClear()
        integrationAddSpy.mockClear()

        await processBroadcastContacts(BROADCAST_ID)

        expect(scopedReads().length).toBeLessThanOrEqual(MAX_LANES)
        expect(roomReads().length).toBeLessThanOrEqual(MAX_LANES)
        for (const contactInboxId of enqueuedContacts()) {
          handedOff.add(contactInboxId)
        }
      }

      expect(handedOff.size).toBe(600)
    })

    test("is not complete while a full head shows recipients and inboxes were not worked", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 10 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      const remembered = statefulDrainedSet()
      seedPending(rows("i000", 40))

      await processBroadcastContacts(BROADCAST_ID)

      expect(markHandoffCompleted).not.toHaveBeenCalled()
      // A full head tells holders only: nothing is drained from it. Only the
      // inboxes this tick read itself (which ones depends on the minute) are.
      const readInboxIds = scopedReads().map(
        ([input]) => (input as { inboxId?: string }).inboxId,
      )
      expect(new Set(readInboxIds).size).toBeLessThanOrEqual(MAX_LANES)
      for (const inboxId of remembered) {
        expect(readInboxIds).toContain(inboxId)
      }
      expect(remembered.has("i000")).toBe(false)
    })

    test("an empty head completes the broadcast on the same tick", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      const remembered = statefulDrainedSet()
      seedPending([])

      await processBroadcastContacts(BROADCAST_ID)

      expect(remembered.size).toBe(300)
      expect(markHandoffCompleted).toHaveBeenCalled()
    })

    test("with 3 holders, the broadcast completes within 2 ticks of sending them", async () => {
      const holders = ["i010", "i150", "i299"]
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      const handedOff = new Set<string>()
      seedPending(
        holders.flatMap((inboxId) => rows(inboxId, 4)),
        (row) => handedOff.has(row.contactInboxId),
      )
      statefulDrainedSet()

      for (let tick = 0; tick < 2; tick++) {
        await processBroadcastContacts(BROADCAST_ID)
        for (const contactInboxId of enqueuedContacts()) {
          handedOff.add(contactInboxId)
        }
      }

      expect(handedOff.size).toBe(12)
      expect(markHandoffCompleted).toHaveBeenCalled()
    })

    test("completes once the last inboxes are seen drained", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      listDrainedInboxIds.mockResolvedValue(manyInboxes.slice(MAX_LANES))
      seedPending([])

      await processBroadcastContacts(BROADCAST_ID)

      expect(markHandoffCompleted).toHaveBeenCalled()
    })

    test("a claim error gives back the lane's ids and those of the lanes already booked", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      seedPending([...rows("a", 1), ...rows("b", 1)])
      claimInFlight.mockImplementation(
        ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) =>
          inboxId === "b" && claims.length > 0
            ? Promise.reject(new Error("second chunk failed"))
            : Promise.resolve({
                granted: claims.length,
                room: 1000,
                activeSources: 1,
                paused: false,
                expiredJobIds: [],
              }),
      )

      await expect(processBroadcastContacts(BROADCAST_ID)).resolves.toEqual({
        processed: 0,
      })

      expect(integrationAddSpy).not.toHaveBeenCalled()
      const released = releaseInFlight.mock.calls.map(([input]) => input)
      expect(released).toContainEqual(
        expect.objectContaining({
          inboxId: "a",
          jobIds: [jobId("a-contact-0")],
        }),
      )
      expect(released).toContainEqual(
        expect.objectContaining({
          inboxId: "b",
          jobIds: [jobId("b-contact-0")],
        }),
      )
    })

    /** A drained set that remembers across ticks, like the Redis one. */
    const statefulDrainedSet = () => {
      const remembered = new Set<string>()
      listDrainedInboxIds.mockImplementation(() =>
        Promise.resolve([...remembered]),
      )
      markInboxesDrained.mockImplementation(
        (_run: unknown, inboxIds: string[]) => {
          for (const inboxId of inboxIds) {
            remembered.add(inboxId)
          }
          return Promise.resolve()
        },
      )
      return remembered
    }

    test("an audience on 3 of 300 inboxes is sent on the first tick at the configured rate", async () => {
      const holders = ["i010", "i150", "i299"]
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 40 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      seedPending(holders.flatMap((inboxId) => rows(inboxId, 10)))
      const remembered = statefulDrainedSet()

      await processBroadcastContacts(BROADCAST_ID)

      expect(countByInbox()).toEqual({ i010: 10, i150: 10, i299: 10 })
      expect(listHeadPendingInboxes).toHaveBeenCalledWith({
        broadcastId: BROADCAST_ID,
        limit: 40,
      })
      // The head listed every pending recipient: the other inboxes are empty.
      expect(remembered.size).toBe(297)
      for (const holder of holders) {
        expect(remembered.has(holder)).toBe(false)
      }
    })

    test("reads no head page when the inboxes fit in one tick", async () => {
      const sixteen = manyInboxes.slice(0, MAX_LANES)
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...sixteen))
      seedPending(rows("i000", 600))

      await processBroadcastContacts(BROADCAST_ID)

      expect(
        listPendingRecipients.mock.calls.filter(
          ([input]) => (input as { inboxId?: string }).inboxId === undefined,
        ),
      ).toHaveLength(0)
    })

    test("reads every inbox, without a heavy query, when the drained set cannot be read", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      listDrainedInboxIds.mockRejectedValue(new Error("redis down"))
      seedPending(rows("i001", 2))

      await processBroadcastContacts(BROADCAST_ID)

      expect(countByInbox()).toEqual({ i001: 2 })
    })

    test("16 blocked holders leave lanes to the other inboxes, so a healthy non-holder is sent within a few ticks", async () => {
      const blocked = manyInboxes.slice(0, 16)
      const healthy = "i299"
      const everyInbox = [...blocked, ...manyInboxes.slice(16, 30), healthy]
      // A head page that the blocked holders fill, so the healthy inbox is no holder.
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 40 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...everyInbox))
      seedPending([
        ...blocked.flatMap((inboxId) => rows(inboxId, 3)),
        ...rows(healthy, 2),
      ])
      statefulDrainedSet()
      claimInFlight.mockImplementation(
        ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) =>
          Promise.resolve({
            granted: claims.length,
            room: blocked.includes(inboxId) ? 0 : 1000,
            activeSources: 1,
            paused: false,
            expiredJobIds: [],
          }),
      )

      for (let tick = 0; tick < 6; tick++) {
        vi.spyOn(Date, "now").mockReturnValue(minute(tick))
        await processBroadcastContacts(BROADCAST_ID)
      }

      expect(Object.keys(countByInbox())).toEqual([healthy])
    })

    test("a read of an inbox not known to hold recipients that times out leaves it undrained, still sends the holder and does not complete", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 4 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      seedPending(rows("i010", 10))
      const seeded = listPendingRecipients.getMockImplementation()
      const timedOutInboxIds = new Set<string>()
      listPendingRecipients.mockImplementation(
        (input: { inboxId?: string; statementTimeoutMs?: number }) => {
          if (input.statementTimeoutMs === 250 && input.inboxId) {
            timedOutInboxIds.add(input.inboxId)
            return Promise.reject(
              Object.assign(new Error("timeout"), { code: "57014" }),
            )
          }
          return seeded?.(input)
        },
      )
      const remembered = statefulDrainedSet()

      await processBroadcastContacts(BROADCAST_ID)

      // The lanes the holder leaves go to the search for the others.
      expect(timedOutInboxIds.size).toBeGreaterThan(0)
      expect(Object.keys(countByInbox())).toEqual(["i010"])
      for (const inboxId of timedOutInboxIds) {
        expect(remembered.has(inboxId)).toBe(false)
      }
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test("a holder read that times out leaves the lane undrained and sends nothing from it", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 4 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      seedPending(rows("i010", 10))
      const seeded = listPendingRecipients.getMockImplementation()
      listPendingRecipients.mockImplementation(
        (input: { inboxId?: string; statementTimeoutMs?: number }) =>
          input.inboxId === "i010"
            ? Promise.reject(
                Object.assign(new Error("timeout"), { code: "57014" }),
              )
            : seeded?.(input),
      )
      const remembered = statefulDrainedSet()

      await processBroadcastContacts(BROADCAST_ID)

      expect(listPendingRecipients).toHaveBeenCalledWith(
        expect.objectContaining({
          inboxId: "i010",
          statementTimeoutMs: 2000,
        }),
      )
      expect(integrationAddSpy).not.toHaveBeenCalled()
      expect(remembered.has("i010")).toBe(false)
      expect(markHandoffCompleted).not.toHaveBeenCalled()
    })

    test("lane reads carry a timeout, also for a broadcast whose inboxes fit in one tick, and a single inbox reads without one", async () => {
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
      seedPending([...rows("a", 2), ...rows("b", 2)])

      await processBroadcastContacts(BROADCAST_ID)

      const scoped = listPendingRecipients.mock.calls
        .map(([input]) => input as { inboxId?: string })
        .filter((input) => input.inboxId !== undefined)
      expect(scoped.length).toBeGreaterThan(0)
      for (const read of scoped) {
        expect(read).toHaveProperty("statementTimeoutMs", 2000)
      }

      listPendingRecipients.mockClear()
      listSendInboxes.mockResolvedValue(inboxesOf("a"))
      await processBroadcastContacts(BROADCAST_ID)
      for (const [read] of listPendingRecipients.mock.calls) {
        expect(read).not.toHaveProperty("statementTimeoutMs")
      }
    })

    test("a holder read of a broadcast over many inboxes has the generous timeout, a probe the short one", async () => {
      listSendableById.mockResolvedValue([
        flowBroadcast({ sendRatePerMinute: 40 }),
      ])
      listSendInboxes.mockResolvedValue(inboxesOf(...manyInboxes))
      seedPending(rows("i010", 100))

      await processBroadcastContacts(BROADCAST_ID)

      const timeouts = new Map(
        listPendingRecipients.mock.calls.map(([input]) => {
          const read = input as {
            inboxId?: string
            statementTimeoutMs?: number
          }
          return [read.inboxId, read.statementTimeoutMs]
        }),
      )
      expect(timeouts.get("i010")).toBe(2000)
      const probeTimeouts = [...timeouts]
        .filter(([inboxId]) => inboxId !== "i010")
        .map(([, timeout]) => timeout)
      expect(probeTimeouts.length).toBeGreaterThan(0)
      expect(new Set(probeTimeouts)).toEqual(new Set([250]))
    })

    test("a broadcast with more than the lane cap of empty blocked inboxes completes", async () => {
      const twenty = manyInboxes.slice(0, 20)
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...twenty))
      seedPending([])
      // A head that cannot clear the other inboxes (e.g. a full page of rows).
      listHeadPendingInboxes.mockResolvedValue({
        inboxIds: [],
        isComplete: false,
      })
      statefulDrainedSet()
      claimInFlight.mockImplementation(({ claims }: { claims: unknown[] }) =>
        Promise.resolve({
          granted: claims.length,
          room: 0,
          activeSources: 1,
          paused: true,
          expiredJobIds: [],
        }),
      )

      await processBroadcastContacts(BROADCAST_ID)
      expect(markHandoffCompleted).not.toHaveBeenCalled()
      await processBroadcastContacts(BROADCAST_ID)

      expect(markHandoffCompleted).toHaveBeenCalled()
    })

    test("with 64 inboxes every selected lane gets its share of the reconcile budget and all are reconciled", async () => {
      const sixtyFour = manyInboxes.slice(0, 64)
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...sixtyFour))
      seedPending(sixtyFour.flatMap((inboxId) => rows(inboxId, 1)))
      claimInFlight.mockImplementation(
        ({
          inboxId,
          claims,
          expiredLimit,
        }: {
          inboxId: string
          claims: unknown[]
          expiredLimit?: number
        }) =>
          Promise.resolve({
            granted: claims.length,
            room: 1000,
            activeSources: 1,
            paused: false,
            expiredJobIds: Array.from(
              { length: expiredLimit ?? 0 },
              (_, index) =>
                `broadcast-send-contact-x-${inboxId}-c${index}-flow-r0`,
            ),
          }),
      )
      const reconciled = new Set<string>()

      for (let tick = 0; tick < 8; tick++) {
        vi.spyOn(Date, "now").mockReturnValue(minute(tick))
        renewInFlight.mockClear()
        claimInFlight.mockClear()
        await processBroadcastContacts(BROADCAST_ID)
        const limits = claimInFlight.mock.calls
          .map(([input]) => (input as { expiredLimit?: number }).expiredLimit)
          .filter((limit) => limit !== undefined && limit > 0)
        expect(limits).toHaveLength(MAX_LANES)
        expect(Math.min(...(limits as number[]))).toBeGreaterThanOrEqual(31)
        for (const [input] of renewInFlight.mock.calls) {
          if ((input as { jobIds: string[] }).jobIds.length > 0) {
            reconciled.add((input as { inboxId: string }).inboxId)
          }
        }
      }

      expect(reconciled.size).toBe(64)
    })

    test("reconciliation reaches every inbox over several renewal periods", async () => {
      const twenty = manyInboxes.slice(0, 20)
      listSendableById.mockResolvedValue([flowBroadcast()])
      listSendInboxes.mockResolvedValue(inboxesOf(...twenty))
      seedPending([])
      listHeadPendingInboxes.mockResolvedValue({
        inboxIds: [],
        isComplete: false,
      })
      claimInFlight.mockImplementation(
        async ({
          inboxId,
          claims,
          expiredLimit,
        }: {
          inboxId: string
          claims: unknown[]
          expiredLimit?: number
        }) => ({
          granted: claims.length,
          room: 1000,
          activeSources: 1,
          paused: false,
          expiredJobIds: Array.from(
            { length: expiredLimit ?? 0 },
            (_, index) =>
              `broadcast-send-contact-x-${inboxId}-c${index}-flow-r0`,
          ),
        }),
      )
      const reconciled = new Set<string>()

      for (let tick = 0; tick < 40; tick++) {
        vi.spyOn(Date, "now").mockReturnValue(minute(tick))
        renewInFlight.mockClear()
        await processBroadcastContacts(BROADCAST_ID)
        for (const [input] of renewInFlight.mock.calls) {
          if ((input as { jobIds: string[] }).jobIds.length > 0) {
            reconciled.add((input as { inboxId: string }).inboxId)
          }
        }
      }

      expect(reconciled.size).toBe(20)
    })
  })

  test("gives back the places claimed this tick, then rethrows, when a read after the bookings fails", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending(rows("b", 1))
    const seeded = listPendingRecipients.getMockImplementation()
    listPendingRecipients.mockImplementation(
      async (input: { limit: number; inboxId?: string }) => {
        if (input.inboxId === "a" && input.limit === 1) {
          throw new Error("db down")
        }
        return (await seeded?.(input)) ?? []
      },
    )
    claimInFlight.mockImplementation(
      async ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) => ({
        granted: claims.length,
        room: inboxId === "a" ? 0 : 1000,
        activeSources: 1,
        paused: false,
      }),
    )

    await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
      "db down",
    )

    expect(integrationAddSpy).not.toHaveBeenCalled()
    expect(releaseInFlight).toHaveBeenCalledWith({
      inboxId: "b",
      channel: "messenger",
      jobIds: [jobId("b-contact-0")],
    })
  })

  test("a paused inbox hands its share to the others and blocks completion", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 10 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([...rows("a", 20), ...rows("b", 20)])
    claimInFlight.mockImplementation(
      async ({ inboxId, claims }: { inboxId: string; claims: unknown[] }) => ({
        granted: claims.length,
        room: 1000,
        activeSources: 1,
        paused: inboxId === "a",
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(countByInbox()).toEqual({ b: 10 })
    expect(markHandoffCompleted).not.toHaveBeenCalled()
  })

  test("shares an inbox's room between the senders on it", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 50))
    claimInFlight.mockImplementation(
      async ({ claims }: { claims: unknown[] }) => ({
        granted: claims.length,
        room: 21,
        activeSources: 3,
        paused: false,
      }),
    )

    await processBroadcastContacts(BROADCAST_ID)

    expect(integrationAddSpy).toHaveBeenCalledTimes(7)
  })

  test("reads no strays while an inbox still has pending recipients", async () => {
    listSendableById.mockResolvedValue([
      flowBroadcast({ sendRatePerMinute: 4 }),
    ])
    listSendInboxes.mockResolvedValue(inboxesOf("a", "b"))
    seedPending([
      ...rows("a", 10),
      ...rows("b", 1),
      pendingRecipient("gone", 0),
    ])

    await processBroadcastContacts(BROADCAST_ID)

    for (const [input] of listPendingRecipients.mock.calls) {
      expect(input).toHaveProperty("inboxId")
    }
  })

  test("settles a recipient that fails its checks without booking, claiming or weighing it", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    const smsRecipient = makeContactOnBroadcast({
      contactInbox: { id: "ci-sms", inboxId: "inbox-1", channel: "sms" },
      contact: { smsOptIn: false },
    })
    seedPending([smsRecipient])

    await processBroadcastContacts(BROADCAST_ID)

    expect(markContactFailedCalls).toHaveLength(1)
    expect(estimateStartNodeMessages).not.toHaveBeenCalled()
    expect(bookSends).not.toHaveBeenCalled()
    expect(claimInFlight).toHaveBeenCalledTimes(1)
    expect(integrationAddSpy).not.toHaveBeenCalled()
  })

  test("a failing flow estimate makes the tick throw instead of pausing the broadcast", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 2))
    estimateStartNodeMessages.mockRejectedValue(new Error("db down"))

    await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
      "db down",
    )

    expect(bookSends).not.toHaveBeenCalled()
    expect(integrationAddSpy).not.toHaveBeenCalled()
  })

  test("keeps the claim of a job that was added when marking it sent fails", async () => {
    listSendableById.mockResolvedValue([flowBroadcast()])
    seedPending(rows("inbox-1", 1))
    markContactSentIfSending.mockRejectedValue(new Error("db down"))

    await expect(processBroadcastContacts(BROADCAST_ID)).rejects.toThrow(
      "db down",
    )

    expect(integrationAddSpy).toHaveBeenCalledTimes(1)
    expect(releaseInFlight).not.toHaveBeenCalled()
  })
})
