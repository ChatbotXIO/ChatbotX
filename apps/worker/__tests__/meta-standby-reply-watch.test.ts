import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  readAudienceNow: vi.fn(),
  armReplyWatchForStandbyMessage: vi.fn(),
  clearWatchOnReply: vi.fn(),
  findByUncached: vi.fn(),
  enqueueMetaReplyWatch: vi.fn(),
  enqueueMetaReplyWatchReplay: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  metaBusinessAgentService: { readAudienceNow: mocks.readAudienceNow },
  armReplyWatchForStandbyMessage: mocks.armReplyWatchForStandbyMessage,
  clearWatchOnReply: mocks.clearWatchOnReply,
  contactInboxService: { findByUncached: mocks.findByUncached },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueMetaReplyWatch: mocks.enqueueMetaReplyWatch,
  enqueueMetaReplyWatchReplay: mocks.enqueueMetaReplyWatchReplay,
  META_REPLY_WATCH_DELAY_MS: 300_000,
  META_REPLY_WATCH_REPLAY_MARGIN_MS: 15_000,
}))
vi.mock("../src/meta-business-agent/routing", () => ({
  metaBusinessAgentWorkerRequest: (ref: {
    workspaceId: string
    inboxId: string
  }) => ({ workspaceId: ref.workspaceId, inboxId: ref.inboxId, gateway: "gw" }),
  routingRefreshPorts: { queueRoutingRefresh: "refresh-port" },
}))

const { trackStandbyForReplyWatch } = await import(
  "../src/meta-business-agent/standby-reply-watch"
)

const REQUEST = { workspaceId: "ws-1", inboxId: "inbox-1", gateway: "gw" }
const CREATED_AT = new Date("2026-10-01T09:00:05.000Z")
const PROVIDER_AT = new Date("2026-10-01T09:00:00.000Z")
const PREVIOUS_REPLY_AT = new Date("2026-10-01T08:00:00.000Z")
const REPLAY_PAYLOAD = { entry: [{ changes: [] }] }
const contactInbox = {
  id: "ci-1",
  contactId: "contact-1",
  aiReplyWatchOutcome: null,
}

const customerMessage = {
  id: "msg-1",
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  messageType: "incoming",
  createdAt: CREATED_AT,
}
const echo = (contentAttributes: unknown) => ({
  id: "echo-1",
  conversationId: "conv-1",
  contactInboxId: "ci-1",
  messageType: "outgoing",
  createdAt: CREATED_AT,
  contentAttributes,
})

const props = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: "ws-1",
  inboxId: "inbox-1",
  integrationType: "whatsapp",
  integrationIdentifier: "phone-1",
  ownerReplayPayload: REPLAY_PAYLOAD,
  providerTimestamp: PROVIDER_AT,
  standbyCopy: customerMessage,
  aiReplyWatchOutcome: null,
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readAudienceNow.mockResolvedValue("testNumbersOnly")
  mocks.findByUncached.mockResolvedValue(contactInbox)
  mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
    verdict: "arm",
    generation: 4,
    previousReplyAt: PREVIOUS_REPLY_AT,
  })
  mocks.clearWatchOnReply.mockResolvedValue(undefined)
})

describe("a customer message on a thread another responder holds", () => {
  test("arms the watch and queues its job, with the replay payload carried in the job (not in the database)", async () => {
    await trackStandbyForReplyWatch(props())

    expect(
      mocks.armReplyWatchForStandbyMessage,
    ).toHaveBeenCalledExactlyOnceWith(REQUEST, {
      contactInbox,
      audience: "testNumbersOnly",
      messageId: "msg-1",
      messageAt: PROVIDER_AT,
      ports: { queueRoutingRefresh: "refresh-port" },
    })
    expect(mocks.enqueueMetaReplyWatch).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      inboxId: "inbox-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      generation: 4,
      previousReplyAt: PREVIOUS_REPLY_AT.toISOString(),
      replay: {
        integrationType: "whatsapp",
        integrationIdentifier: "phone-1",
        messageId: "msg-1",
        payload: REPLAY_PAYLOAD,
      },
    })
  })

  test("a delivery with no provider time is ordered by the time it was stored; one with no replay payload queues a job without one", async () => {
    await trackStandbyForReplyWatch(
      props({ providerTimestamp: undefined, ownerReplayPayload: undefined }),
    )

    expect(mocks.armReplyWatchForStandbyMessage).toHaveBeenCalledWith(
      REQUEST,
      expect.objectContaining({
        messageAt: CREATED_AT,
        ports: { queueRoutingRefresh: "refresh-port" },
      }),
    )
    expect(mocks.enqueueMetaReplyWatch.mock.calls[0][0]).not.toHaveProperty(
      "replay",
    )
  })

  test.each([
    "notTestOnly",
    "monitoringUnavailable",
    "notExcluded",
  ])("the %s verdict queues no watch job and no follow-up", async (verdict) => {
    mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
      verdict,
      generation: null,
    })

    await trackStandbyForReplyWatch(props())

    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
    expect(mocks.enqueueMetaReplyWatchReplay).not.toHaveBeenCalled()
  })

  test("a retry of the message that armed the watch (its job enqueue failed) re-queues the watch's own job with the replay, not a follow-up", async () => {
    mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
      verdict: "alreadyWatching",
      generation: null,
    })
    mocks.findByUncached.mockResolvedValue({
      ...contactInbox,
      aiReplyWatchOutcome: "pending",
      aiReplyWatchMessageId: "msg-1",
      aiReplyWatchGeneration: 3,
      aiReplyWatchSince: new Date(Date.now() - 60_000),
    })

    await trackStandbyForReplyWatch(props())

    expect(mocks.enqueueMetaReplyWatchReplay).not.toHaveBeenCalled()
    expect(mocks.enqueueMetaReplyWatch).toHaveBeenCalledExactlyOnceWith(
      {
        workspaceId: "ws-1",
        inboxId: "inbox-1",
        contactInboxId: "ci-1",
        contactId: "contact-1",
        generation: 3,
        replay: {
          integrationType: "whatsapp",
          integrationIdentifier: "phone-1",
          messageId: "msg-1",
          payload: REPLAY_PAYLOAD,
        },
      },
      { delayMs: expect.any(Number) },
    )
    const { delayMs } = mocks.enqueueMetaReplyWatch.mock.calls[0][1]
    expect(delayMs).toBeGreaterThan(235_000)
    expect(delayMs).toBeLessThanOrEqual(240_000)
  })

  describe("a later message of a burst a watch already covers", () => {
    const laterMessage = { ...customerMessage, id: "msg-2" }

    test("a burst that ended flagged has no take to follow: sameBurst on a flagged thread queues nothing", async () => {
      mocks.findByUncached.mockResolvedValue({
        ...contactInbox,
        aiReplyWatchOutcome: "flagged",
      })
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict: "sameBurst",
        generation: null,
      })

      await trackStandbyForReplyWatch(props({ standbyCopy: laterMessage }))

      expect(mocks.enqueueMetaReplyWatchReplay).not.toHaveBeenCalled()
      expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
    })

    test.each([
      "alreadyWatching",
      "sameBurst",
      "lostRace",
    ])("the %s verdict queues ONE follow-up replay job for that message, never a second watch job", async (verdict) => {
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict,
        generation: null,
      })

      await trackStandbyForReplyWatch(props({ standbyCopy: laterMessage }))

      expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
      expect(mocks.enqueueMetaReplyWatchReplay).toHaveBeenCalledExactlyOnceWith(
        {
          workspaceId: "ws-1",
          inboxId: "inbox-1",
          contactInboxId: "ci-1",
          messageAt: PROVIDER_AT.toISOString(),
          replay: {
            integrationType: "whatsapp",
            integrationIdentifier: "phone-1",
            messageId: "msg-2",
            payload: REPLAY_PAYLOAD,
          },
        },
        { delayMs: expect.any(Number) },
      )
    })

    test("is delayed past the time left on the watch (full delay when the start is unknown)", async () => {
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict: "alreadyWatching",
        generation: null,
      })
      mocks.findByUncached.mockResolvedValue({
        ...contactInbox,
        aiReplyWatchSince: new Date(Date.now() - 60_000),
      })

      await trackStandbyForReplyWatch(props({ standbyCopy: laterMessage }))
      mocks.findByUncached.mockResolvedValue(contactInbox)
      await trackStandbyForReplyWatch(props({ standbyCopy: laterMessage }))

      const [withStart, withoutStart] =
        mocks.enqueueMetaReplyWatchReplay.mock.calls.map(
          (call) => call[1].delayMs as number,
        )
      // 5 min watch - 1 min elapsed + 15 s margin
      expect(withStart).toBeGreaterThan(250_000)
      expect(withStart).toBeLessThanOrEqual(255_000)
      expect(withoutStart).toBe(315_000)
    })

    test("keeps the burst's spacing: M2 at +10 s and M3 at +40 s get delays 30 s apart", async () => {
      const since = new Date(Date.now() - 60_000)
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict: "alreadyWatching",
        generation: null,
      })
      mocks.findByUncached.mockResolvedValue({
        ...contactInbox,
        aiReplyWatchSince: since,
      })

      for (const [id, offsetMs] of [
        ["msg-2", 10_000],
        ["msg-3", 40_000],
      ] as const) {
        await trackStandbyForReplyWatch(
          props({
            standbyCopy: { ...customerMessage, id },
            providerTimestamp: new Date(since.getTime() + offsetMs),
          }),
        )
      }

      const [m2, m3] = mocks.enqueueMetaReplyWatchReplay.mock.calls.map(
        (call) => call[1].delayMs as number,
      )
      expect(Math.abs(m3 - m2 - 30_000)).toBeLessThan(50)
    })

    test("a message with no replay payload queues no follow-up (it cannot be replayed)", async () => {
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict: "alreadyWatching",
        generation: null,
      })

      await trackStandbyForReplyWatch(
        props({ standbyCopy: laterMessage, ownerReplayPayload: undefined }),
      )

      expect(mocks.enqueueMetaReplyWatchReplay).not.toHaveBeenCalled()
    })

    test("a failed follow-up enqueue rethrows so the standby job retries (the job id dedupes the retry)", async () => {
      mocks.armReplyWatchForStandbyMessage.mockResolvedValue({
        verdict: "sameBurst",
        generation: null,
      })
      mocks.enqueueMetaReplyWatchReplay.mockRejectedValue(new Error("redis"))

      await expect(
        trackStandbyForReplyWatch(props({ standbyCopy: laterMessage })),
      ).rejects.toThrow("redis")
    })
  })

  test.each([
    ["answers everyone", "live"],
    ["is off", "disabled"],
    ["cannot be read", "unknown"],
  ])("a number whose agent %s costs only the cached audience read: no thread read, no Meta read", async (_label, audience) => {
    mocks.readAudienceNow.mockResolvedValue(audience)

    await trackStandbyForReplyWatch(props())

    expect(mocks.findByUncached).not.toHaveBeenCalled()
    expect(mocks.armReplyWatchForStandbyMessage).not.toHaveBeenCalled()
    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
  })

  test("a channel Meta's agent does not cover costs nothing at all", async () => {
    await trackStandbyForReplyWatch(props({ integrationType: "messenger" }))

    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
  })

  test("a thread that is gone queues nothing", async () => {
    mocks.findByUncached.mockResolvedValue(undefined)

    await trackStandbyForReplyWatch(props())

    expect(mocks.armReplyWatchForStandbyMessage).not.toHaveBeenCalled()
  })

  test("the thread is read bound to the inbox the delivery came from", async () => {
    await trackStandbyForReplyWatch(props())

    expect(mocks.findByUncached).toHaveBeenCalledExactlyOnceWith({
      where: { id: "ci-1", inboxId: "inbox-1" },
    })
  })

  test("a failure rethrows so the standby job retries; the job is queued only after a successful arm", async () => {
    mocks.armReplyWatchForStandbyMessage.mockRejectedValue(new Error("meta"))

    await expect(trackStandbyForReplyWatch(props())).rejects.toThrow("meta")

    expect(mocks.enqueueMetaReplyWatch).not.toHaveBeenCalled()
  })

  test("a failed job enqueue after the arm rethrows (the recovery sweep re-queues a pending watch with no job)", async () => {
    mocks.enqueueMetaReplyWatch.mockRejectedValue(new Error("redis down"))

    await expect(trackStandbyForReplyWatch(props())).rejects.toThrow(
      "redis down",
    )
  })
})

describe("another responder's echo on the standby feed", () => {
  test("a Service echo with its provider timestamp can end a watch", async () => {
    await trackStandbyForReplyWatch(
      props({
        aiReplyWatchOutcome: "pending",
        standbyCopy: echo({
          threadControlEcho: true,
          echoKind: "service",
          providerTimestamp: PROVIDER_AT.toISOString(),
        }),
      }),
    )

    expect(mocks.clearWatchOnReply).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      reply: { echoKind: "service", providerTimestamp: PROVIDER_AT },
    })
    // An echo never arms a watch and never reads the agent's state.
    expect(mocks.readAudienceNow).not.toHaveBeenCalled()
  })

  const serviceEcho = echo({
    echoKind: "service",
    providerTimestamp: PROVIDER_AT.toISOString(),
  })

  test("a Service echo on a thread whose watch already ended (autoTaken) costs no write at all", async () => {
    await trackStandbyForReplyWatch(
      props({ aiReplyWatchOutcome: "autoTaken", standbyCopy: serviceEcho }),
    )

    expect(mocks.clearWatchOnReply).not.toHaveBeenCalled()
  })

  test("a Service echo with no watch on a test-only number is recorded (reply before arm)", async () => {
    await trackStandbyForReplyWatch(props({ standbyCopy: serviceEcho }))

    expect(mocks.clearWatchOnReply).toHaveBeenCalledTimes(1)
  })

  test("an echo is applied through the one atomic write even when the outcome read was null (a watch armed since is cleared by the same statement)", async () => {
    await trackStandbyForReplyWatch(props({ standbyCopy: serviceEcho }))

    expect(mocks.clearWatchOnReply).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      reply: { echoKind: "service", providerTimestamp: PROVIDER_AT },
    })
  })

  test("a Service echo with no watch on a number that answers everyone costs no write", async () => {
    mocks.readAudienceNow.mockResolvedValue("everyone")

    await trackStandbyForReplyWatch(props({ standbyCopy: serviceEcho }))

    expect(mocks.clearWatchOnReply).not.toHaveBeenCalled()
  })

  test("a flagged watch is cleared by a reply too", async () => {
    await trackStandbyForReplyWatch(
      props({
        aiReplyWatchOutcome: "flagged",
        standbyCopy: echo({
          echoKind: "service",
          providerTimestamp: PROVIDER_AT.toISOString(),
        }),
      }),
    )

    expect(mocks.clearWatchOnReply).toHaveBeenCalledTimes(1)
  })

  test("a template echo is handed over as a template: business decides it never qualifies", async () => {
    await trackStandbyForReplyWatch(
      props({
        aiReplyWatchOutcome: "pending",
        standbyCopy: echo({
          echoKind: "template",
          providerTimestamp: PROVIDER_AT.toISOString(),
        }),
      }),
    )

    expect(mocks.clearWatchOnReply).toHaveBeenCalledWith(
      expect.objectContaining({
        reply: { echoKind: "template", providerTimestamp: PROVIDER_AT },
      }),
    )
  })

  test.each([
    ["no timestamp", { echoKind: "service" }],
    [
      "an unusable timestamp",
      { echoKind: "service", providerTimestamp: "not-a-date" },
    ],
  ])("an echo with %s is handed over without a time, so it can never clear a watch", async (_label, attributes) => {
    await trackStandbyForReplyWatch(
      props({ aiReplyWatchOutcome: "pending", standbyCopy: echo(attributes) }),
    )

    expect(mocks.clearWatchOnReply).toHaveBeenCalledWith(
      expect.objectContaining({
        reply: { echoKind: "service", providerTimestamp: null },
      }),
    )
  })

  test.each([
    ["no attributes", undefined],
    ["a plain message", { threadControlEcho: true }],
    ["an unknown kind", { echoKind: "marketing" }],
    ["a malformed value", "service"],
  ])("an echo with %s is ignored", async (_label, attributes) => {
    await trackStandbyForReplyWatch(
      props({ aiReplyWatchOutcome: "pending", standbyCopy: echo(attributes) }),
    )

    expect(mocks.clearWatchOnReply).not.toHaveBeenCalled()
  })

  test("a failure clearing rethrows so the standby job retries", async () => {
    mocks.clearWatchOnReply.mockRejectedValue(new Error("db down"))

    await expect(
      trackStandbyForReplyWatch(
        props({
          aiReplyWatchOutcome: "pending",
          standbyCopy: echo({
            echoKind: "service",
            providerTimestamp: PROVIDER_AT.toISOString(),
          }),
        }),
      ),
    ).rejects.toThrow("db down")
  })
})

test("any other message type is ignored", async () => {
  await trackStandbyForReplyWatch(
    props({ standbyCopy: { ...customerMessage, messageType: "activity" } }),
  )

  expect(mocks.readAudienceNow).not.toHaveBeenCalled()
  expect(mocks.clearWatchOnReply).not.toHaveBeenCalled()
})
