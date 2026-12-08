import { beforeEach, describe, expect, test, vi } from "vitest"
import {
  createFakeGateway,
  INBOX_ID,
  metaFailure,
  settings,
  TARGET,
  unknownOutcome,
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
  schedule: vi.fn(),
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
    getByInbox: vi.fn().mockResolvedValue(null),
    isCleanupOverdue: vi.fn(),
  },
}))
vi.mock("../src/webshop/service", () => ({ webshopService: {} }))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueExternalAgentConnectorCleanup: vi.fn(),
}))
vi.mock("../src/platform/settings", () => ({}))

const { metaBusinessAgentService } = await import(
  "../src/meta-business-agent/service"
)

const gateway = createFakeGateway()
const request = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID, gateway }

const entry = (
  id: string,
  phone: string | null,
  bsuid: string | null = null,
) => ({
  id,
  consumer_phone_number: phone,
  consumer_bsuid: bsuid,
})

/** Meta's 400 for a duplicate and for a malformed identity: the same text for both. */
const ambiguousRejection = () =>
  metaFailure("invalidRequest", {
    detail: "The request or consumer identifier is invalid",
  })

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
  gateway.afterRolloutChanged.mockResolvedValue(undefined)
  mocks.schedule.mockResolvedValue(undefined)
})

describe("getAudience", () => {
  test.each([
    ["EVERYONE", "everyone"],
    ["ALLOWLISTED_ONLY", "testNumbersOnly"],
  ] as const)("maps Meta's %s to %s and lists the test numbers with the limit", async (metaAudience, audience) => {
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: metaAudience }),
    ])
    gateway.listAllowlist.mockResolvedValue([
      entry("a-1", "+84901234567"),
      entry("a-2", null, "VN.abc"),
    ])

    await expect(
      metaBusinessAgentService.getAudience(request),
    ).resolves.toEqual({
      audience,
      testNumbers: [
        { id: "a-1", phoneNumber: "+84901234567", bsuid: null },
        { id: "a-2", phoneNumber: null, bsuid: "VN.abc" },
      ],
      maxTestNumbers: 20,
    })
  })

  test("an audience Meta does not report is not claimed to be everyone", async () => {
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: undefined }),
    ])
    gateway.listAllowlist.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.getAudience(request),
    ).resolves.toMatchObject({ audience: "testNumbersOnly" })
  })

  test("a number without an agent is not set up", async () => {
    gateway.getSettings.mockResolvedValue([])
    gateway.listAllowlist.mockResolvedValue([])

    await expect(
      metaBusinessAgentService.getAudience(request),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNotSetUp" })
  })
})

describe("updateAudience", () => {
  const readyOverview = () => {
    gateway.getEligibility.mockResolvedValue({ is_eligible: true })
    gateway.getBusinessInfo.mockResolvedValue({})
    gateway.listFaqs.mockResolvedValue([])
    gateway.listSkills.mockResolvedValue([])
  }

  test("sends the audience under the settings lock, syncs routing while live, and returns the overview", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    )
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    ])
    readyOverview()

    const overview = await metaBusinessAgentService.updateAudience(
      request,
      "testNumbersOnly",
    )

    expect(gateway.updateSettings).toHaveBeenCalledWith(TARGET, {
      ai_audience: "ALLOWLISTED_ONLY",
    })
    expect(gateway.afterRolloutChanged).toHaveBeenCalledWith(TARGET)
    expect(overview.status).toBe("liveForTestNumbers")
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:rollout`,
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalledWith([
      `meta-business-agent:${INBOX_ID}`,
    ])
  })

  test("does not touch routing while the agent is off", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ rollout: { enabled: false } }),
    )
    gateway.getSettings.mockResolvedValue([
      settings({ rollout: { enabled: false } }),
    ])
    readyOverview()

    await metaBusinessAgentService.updateAudience(request, "everyone")

    expect(gateway.afterRolloutChanged).not.toHaveBeenCalled()
  })

  test("a definitive refusal changes nothing: the error leaves with no re-read and no routing sync", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("paymentRequired", { httpStatusCode: 400 }),
    )

    await expect(
      metaBusinessAgentService.updateAudience(request, "everyone"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentPaymentRequired" })

    expect(gateway.getSettings).not.toHaveBeenCalled()
    expect(gateway.afterRolloutChanged).not.toHaveBeenCalled()
  })

  test("Meta's plain 400 on a switch to everyone is a missing payment method, not rejected content", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 400 }),
    )

    await expect(
      metaBusinessAgentService.updateAudience(request, "everyone"),
    ).rejects.toMatchObject({
      code: "metaBusinessAgentPaymentRequired",
      httpStatusCode: 409,
    })
  })

  test("a 422 on a switch to everyone is not read as a payment problem", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 422 }),
    )

    await expect(
      metaBusinessAgentService.updateAudience(request, "everyone"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })

  test("the same 400 on test numbers only stays what Meta said: it needs no payment method", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("invalidRequest", { httpStatusCode: 400 }),
    )

    await expect(
      metaBusinessAgentService.updateAudience(request, "testNumbersOnly"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentContentRejected" })
  })

  test("an unknown outcome re-reads settings and answers with what Meta now reports, syncing routing on that state", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "EVERYONE" }),
    ])
    readyOverview()

    const overview = await metaBusinessAgentService.updateAudience(
      request,
      "everyone",
    )

    expect(gateway.updateSettings).toHaveBeenCalledTimes(1)
    expect(overview.status).toBe("live")
    expect(gateway.afterRolloutChanged).toHaveBeenCalledWith(TARGET)
  })

  test("an unknown outcome whose read-back still shows the old audience is an error: no success, no routing sync, no label clear", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings.mockResolvedValue([
      settings({ ai_audience: "TESTERS_ONLY" }),
    ])
    const scheduleLabelClear = vi.fn()

    await expect(
      metaBusinessAgentService.updateAudience(
        { ...request, scheduleInferredOwnerLabelClear: scheduleLabelClear },
        "everyone",
      ),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })

    expect(gateway.afterRolloutChanged).not.toHaveBeenCalled()
    expect(scheduleLabelClear).not.toHaveBeenCalled()
    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("an unknown outcome whose re-read fails too is reported as unknown, and the caches are still dropped", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateAudience(request, "everyone"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })

    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })
})

describe("addTestNumber", () => {
  test("normalises a phone number to E.164 and adds it after listing under the settings lock", async () => {
    gateway.listAllowlist.mockResolvedValue([])
    gateway.addAllowlistEntry.mockResolvedValue(entry("a-1", "+84901234567"))

    const result = await metaBusinessAgentService.addTestNumber(request, {
      phoneNumber: "+84 901 234 567",
    })

    expect(gateway.addAllowlistEntry).toHaveBeenCalledWith(TARGET, {
      consumer_phone_number: "+84901234567",
    })
    expect(result).toEqual({
      testNumber: { id: "a-1", phoneNumber: "+84901234567", bsuid: null },
      alreadyPresent: false,
    })
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:rollout`,
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("a retry returns the entry that is already there without a POST", async () => {
    gateway.listAllowlist.mockResolvedValue([entry("a-1", "+84901234567")])

    await expect(
      metaBusinessAgentService.addTestNumber(request, {
        phoneNumber: "+84901234567",
      }),
    ).resolves.toMatchObject({
      alreadyPresent: true,
      testNumber: { id: "a-1" },
    })

    expect(gateway.addAllowlistEntry).not.toHaveBeenCalled()
  })

  test("a BSUID is added as it is and matched by BSUID", async () => {
    gateway.listAllowlist.mockResolvedValue([entry("a-9", "+84901234567")])
    gateway.addAllowlistEntry.mockResolvedValue(entry("a-2", null, "VN.abc"))

    const result = await metaBusinessAgentService.addTestNumber(request, {
      bsuid: " VN.abc ",
    })

    expect(gateway.addAllowlistEntry).toHaveBeenCalledWith(TARGET, {
      consumer_bsuid: "VN.abc",
    })
    expect(result.testNumber.bsuid).toBe("VN.abc")
  })

  test.each([
    ["a phone without a country code", { phoneNumber: "0901234567" }],
    ["both identities", { phoneNumber: "+84901234567", bsuid: "VN.abc" }],
    ["neither identity", {}],
    ["a blank BSUID", { bsuid: "  " }],
  ])("%s is refused before Meta is asked", async (_name, input) => {
    await expect(
      metaBusinessAgentService.addTestNumber(request, input as never),
    ).rejects.toMatchObject({ code: "validation" })

    expect(gateway.listAllowlist).not.toHaveBeenCalled()
  })

  test("a full list of 20 is refused before the POST", async () => {
    gateway.listAllowlist.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) =>
        entry(`a-${index}`, `+8490000${String(index).padStart(4, "0")}`),
      ),
    )

    await expect(
      metaBusinessAgentService.addTestNumber(request, {
        phoneNumber: "+84901234567",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentTestNumbersFull" })

    expect(gateway.addAllowlistEntry).not.toHaveBeenCalled()
  })

  test("an ambiguous 400 that is a concurrent add of the same identity is the existing entry", async () => {
    gateway.listAllowlist
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([entry("a-1", "+84901234567")])
    gateway.addAllowlistEntry.mockRejectedValue(ambiguousRejection())

    await expect(
      metaBusinessAgentService.addTestNumber(request, {
        phoneNumber: "+84901234567",
      }),
    ).resolves.toMatchObject({
      alreadyPresent: true,
      testNumber: { id: "a-1" },
    })
  })

  test("an ambiguous 400 on a list that filled up meanwhile is the full-list error", async () => {
    gateway.listAllowlist
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(
        Array.from({ length: 20 }, (_, index) =>
          entry(`a-${index}`, `+8490000${String(index).padStart(4, "0")}`),
        ),
      )
    gateway.addAllowlistEntry.mockRejectedValue(ambiguousRejection())

    await expect(
      metaBusinessAgentService.addTestNumber(request, {
        phoneNumber: "+84901234567",
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentTestNumbersFull" })
  })

  test("an ambiguous 400 with the identity absent and room left is Meta's rejection, with its detail", async () => {
    gateway.listAllowlist.mockResolvedValue([])
    gateway.addAllowlistEntry.mockRejectedValue(ambiguousRejection())

    await expect(
      metaBusinessAgentService.addTestNumber(request, { bsuid: "VN.bad" }),
    ).rejects.toMatchObject({
      code: "metaBusinessAgentContentRejected",
      message: expect.stringContaining("consumer identifier is invalid"),
    })
  })

  test("an unknown outcome is settled by listing, never re-sent", async () => {
    gateway.listAllowlist
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([entry("a-1", "+84901234567")])
    gateway.addAllowlistEntry.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.addTestNumber(request, {
        phoneNumber: "+84901234567",
      }),
    ).resolves.toMatchObject({ testNumber: { id: "a-1" } })

    expect(gateway.addAllowlistEntry).toHaveBeenCalledTimes(1)
  })

  test("the caches are dropped even when the add fails", async () => {
    gateway.listAllowlist.mockResolvedValue([])
    gateway.addAllowlistEntry.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.addTestNumber(request, { bsuid: "VN.abc" }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNoAccess" })

    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })
})

describe("removeTestNumber", () => {
  test("deletes the entry and drops the caches", async () => {
    gateway.deleteAllowlistEntry.mockResolvedValue(undefined)

    await metaBusinessAgentService.removeTestNumber(request, "a-1")

    expect(gateway.deleteAllowlistEntry).toHaveBeenCalledWith(TARGET, "a-1")
    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("a 404 from Meta counts as removed", async () => {
    gateway.deleteAllowlistEntry.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )

    await expect(
      metaBusinessAgentService.removeTestNumber(request, "a-1"),
    ).resolves.toBeUndefined()
  })

  test("another failure leaves as its own error", async () => {
    gateway.deleteAllowlistEntry.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )

    await expect(
      metaBusinessAgentService.removeTestNumber(request, "a-1"),
    ).rejects.toMatchObject({ code: "metaBusinessAgentNoAccess" })
  })
})

describe("behaviour", () => {
  const withBehaviour = (overrides: Parameters<typeof settings>[0] = {}) =>
    settings({
      handoff: { enabled: true, message: "", message_selection: "DEFAULT" },
      ...overrides,
    })

  test("reads the live baseline: release on, default message, follow-up on after an hour", async () => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({
        followup: { enabled: true, followup_interval_in_seconds: 3600 },
        never_say_phrases: [],
      }),
    ])

    await expect(
      metaBusinessAgentService.getBehaviour(request),
    ).resolves.toEqual({
      releaseAfterHandoff: true,
      handoffMessage: { mode: "default", text: null },
      followUp: {
        state: "on",
        delay: "1h",
        intervalSeconds: 3600,
        message: null,
      },
      neverSayPhrases: [],
    })
  })

  test.each([
    ["Meta omits the whole follow-up object once it is off", undefined],
    ["follow-up is disabled", { enabled: false }],
    ["the interval is 0", { enabled: true, followup_interval_in_seconds: 0 }],
  ])("%s: follow-up is off, never a 'not configured' value", async (_name, followup) => {
    gateway.getSettings.mockResolvedValue([withBehaviour({ followup })])

    await expect(
      metaBusinessAgentService.getBehaviour(request),
    ).resolves.toMatchObject({
      followUp: { state: "off" },
    })
  })

  test.each([
    ["AGENT", "aiWritten", null],
    ["CUSTOM", "custom", "Please wait"],
  ] as const)("maps the %s handoff message to %s", async (selection, mode, text) => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({
        handoff: {
          enabled: false,
          message: "Please wait",
          message_selection: selection,
        },
      }),
    ])

    await expect(
      metaBusinessAgentService.getBehaviour(request),
    ).resolves.toMatchObject({
      releaseAfterHandoff: false,
      handoffMessage: { mode, text },
    })
  })

  test("a follow-up interval this version has no label for is read as such, and the behaviour can still be changed", async () => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({
        followup: { enabled: true, followup_interval_in_seconds: 42 },
      }),
    ])

    await expect(
      metaBusinessAgentService.getBehaviour(request),
    ).resolves.toMatchObject({
      followUp: { state: "on", delay: null, intervalSeconds: 42 },
    })

    gateway.updateSettings.mockResolvedValue(withBehaviour())
    await metaBusinessAgentService.updateBehaviour(request, {
      followUp: { state: "off" },
    })
    expect(gateway.updateSettings).toHaveBeenCalledWith(TARGET, {
      followup: { enabled: false },
    })
  })

  test("a PATCH reads, merges and PUTs whole nested objects; changing the message keeps the release flag as last read", async () => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({
        handoff: { enabled: true, message: "", message_selection: "DEFAULT" },
      }),
    ])
    gateway.updateSettings.mockResolvedValue(
      withBehaviour({
        handoff: {
          enabled: true,
          message: "Back soon",
          message_selection: "CUSTOM",
        },
      }),
    )

    const result = await metaBusinessAgentService.updateBehaviour(request, {
      handoffMessage: { mode: "custom", text: "Back soon" },
    })

    expect(gateway.updateSettings).toHaveBeenCalledWith(TARGET, {
      handoff: {
        enabled: true,
        message_selection: "CUSTOM",
        message: "Back soon",
      },
    })
    expect(result.handoffMessage).toEqual({ mode: "custom", text: "Back soon" })
    expect(redis.lockedKeys).toContain(
      `meta-business-agent:${INBOX_ID}:rollout`,
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalled()
  })

  test("Meta omits the whole handoff once it is off: it reads as release off with the default message", async () => {
    gateway.getSettings.mockResolvedValue([withBehaviour({ handoff: null })])

    await expect(
      metaBusinessAgentService.getBehaviour(request),
    ).resolves.toMatchObject({
      releaseAfterHandoff: false,
      handoffMessage: { mode: "default", text: null },
    })
  })

  test("a handoff message cannot be changed while release stays off: Meta keeps none, so nothing is sent", async () => {
    gateway.getSettings.mockResolvedValue([withBehaviour({ handoff: null })])

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        handoffMessage: { mode: "custom", text: "Back soon" },
      }),
    ).rejects.toMatchObject({ code: "validation", field: "handoffMessage" })

    expect(gateway.updateSettings).not.toHaveBeenCalled()
  })

  test("release off then on again: the off write is confirmed by an omitted handoff, the on write sends the mode", async () => {
    gateway.getSettings.mockResolvedValueOnce([
      withBehaviour({
        handoff: {
          enabled: true,
          message: "Back soon",
          message_selection: "CUSTOM",
        },
      }),
    ])
    // Meta answers a disabled handoff with no handoff key at all.
    gateway.updateSettings.mockResolvedValueOnce(
      withBehaviour({ handoff: null }),
    )

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        releaseAfterHandoff: false,
      }),
    ).resolves.toMatchObject({ releaseAfterHandoff: false })
    expect(gateway.updateSettings).toHaveBeenLastCalledWith(TARGET, {
      handoff: {
        enabled: false,
        message_selection: "CUSTOM",
        message: "Back soon",
      },
    })

    gateway.getSettings.mockResolvedValueOnce([
      withBehaviour({ handoff: null }),
    ])
    gateway.updateSettings.mockResolvedValueOnce(
      withBehaviour({
        handoff: { enabled: true, message: "", message_selection: "AGENT" },
      }),
    )
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        releaseAfterHandoff: true,
        handoffMessage: { mode: "aiWritten", text: null },
      }),
    ).resolves.toMatchObject({
      releaseAfterHandoff: true,
      handoffMessage: { mode: "aiWritten" },
    })
    expect(gateway.updateSettings).toHaveBeenLastCalledWith(TARGET, {
      handoff: { enabled: true, message_selection: "AGENT" },
    })

    gateway.getSettings.mockResolvedValueOnce([
      withBehaviour({ handoff: null }),
    ])
    gateway.updateSettings.mockResolvedValueOnce(withBehaviour())
    await metaBusinessAgentService.updateBehaviour(request, {
      releaseAfterHandoff: true,
    })
    expect(gateway.updateSettings).toHaveBeenLastCalledWith(TARGET, {
      handoff: { enabled: true, message_selection: "DEFAULT" },
    })
  })

  test("turning follow-up on always sends the interval; off sends only enabled false; phrases replace the whole list", async () => {
    gateway.getSettings.mockResolvedValue([withBehaviour()])
    gateway.updateSettings.mockImplementation((_target, patch) =>
      Promise.resolve({ ...withBehaviour(), ...patch }),
    )

    await metaBusinessAgentService.updateBehaviour(request, {
      followUp: { state: "on", delay: "5m", message: "Still there?" },
      neverSayPhrases: [" refund ", "free"],
    })
    await metaBusinessAgentService.updateBehaviour(request, {
      followUp: { state: "off" },
    })

    expect(gateway.updateSettings).toHaveBeenNthCalledWith(1, TARGET, {
      followup: {
        enabled: true,
        followup_interval_in_seconds: 300,
        message: "Still there?",
      },
      never_say_phrases: ["refund", "free"],
    })
    expect(gateway.updateSettings).toHaveBeenNthCalledWith(2, TARGET, {
      followup: { enabled: false },
    })
  })

  test("an empty patch sends nothing", async () => {
    gateway.getSettings.mockResolvedValue([withBehaviour()])

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {}),
    ).resolves.toMatchObject({
      releaseAfterHandoff: true,
    })

    expect(gateway.updateSettings).not.toHaveBeenCalled()
  })

  test.each([
    [
      "a custom handoff message without text",
      { handoffMessage: { mode: "custom" as const, text: " " } },
    ],
    ["a blank phrase to avoid", { neverSayPhrases: ["ok", " "] }],
  ])("%s is refused before Meta is asked", async (_name, patch) => {
    await expect(
      metaBusinessAgentService.updateBehaviour(request, patch),
    ).rejects.toMatchObject({
      code: "validation",
    })

    expect(gateway.getSettings).not.toHaveBeenCalled()
  })

  test("an unknown outcome returns what Meta now reports; a failing re-read is unknown", async () => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({ never_say_phrases: ["free"] }),
    ])
    gateway.updateSettings.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: ["free"],
      }),
    ).resolves.toMatchObject({ neverSayPhrases: ["free"] })

    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockRejectedValueOnce(unknownOutcome())
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: ["free"],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("an unknown outcome counts as written when Meta omits what was sent empty or off", async () => {
    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour({ never_say_phrases: ["old"] })])
      .mockResolvedValue([withBehaviour({ never_say_phrases: null })])
    gateway.updateSettings.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: [],
      }),
    ).resolves.toMatchObject({ neverSayPhrases: [] })

    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockResolvedValue([withBehaviour({ followup: null })])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        followUp: { state: "off" },
      }),
    ).resolves.toBeDefined()
  })

  test("an unknown outcome confirms equivalent representations: an omitted default message selection, and follow-up at interval 0 as off", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings
      .mockResolvedValueOnce([
        withBehaviour({
          handoff: { enabled: true, message_selection: "AGENT" },
        }),
      ])
      .mockResolvedValue([withBehaviour({ handoff: { enabled: true } })])

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        handoffMessage: { mode: "default", text: null },
      }),
    ).resolves.toMatchObject({ handoffMessage: { mode: "default" } })

    gateway.getSettings
      .mockResolvedValueOnce([
        withBehaviour({
          followup: { enabled: true, followup_interval_in_seconds: 900 },
        }),
      ])
      .mockResolvedValue([
        withBehaviour({
          followup: { enabled: true, followup_interval_in_seconds: 0 },
        }),
      ])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        followUp: { state: "off" },
      }),
    ).resolves.toMatchObject({ followUp: { state: "off" } })
  })

  test("an active follow-up interval or a different custom message is not confirmed by another one", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockResolvedValue([
        withBehaviour({
          followup: { enabled: true, followup_interval_in_seconds: 3600 },
        }),
      ])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        followUp: { state: "on", delay: "15m" },
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })

    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockResolvedValue([
        withBehaviour({
          handoff: {
            enabled: true,
            message: "Other",
            message_selection: "CUSTOM",
          },
        }),
      ])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        handoffMessage: { mode: "custom", text: "Mine" },
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("after an unknown outcome an omitted handoff confirms a sent disabled one (its message is not compared), but never an enabled one", async () => {
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockResolvedValue([withBehaviour({ handoff: null })])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        releaseAfterHandoff: false,
        handoffMessage: { mode: "aiWritten", text: null },
      }),
    ).resolves.toMatchObject({ releaseAfterHandoff: false })

    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour({ handoff: null })])
      .mockResolvedValue([withBehaviour({ handoff: null })])
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        releaseAfterHandoff: true,
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("a failed confirmation read keeps the write's own classification: a 200 that did not apply is unexpected, an unknown outcome stays unknown", async () => {
    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockRejectedValueOnce(unknownOutcome())
    gateway.updateSettings.mockResolvedValue(
      withBehaviour({ never_say_phrases: ["other"] }),
    )
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: ["free"],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentUnexpectedResponse" })

    gateway.getSettings
      .mockResolvedValueOnce([withBehaviour()])
      .mockRejectedValueOnce(unknownOutcome())
    gateway.updateSettings.mockRejectedValue(unknownOutcome())
    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: ["free"],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })

  test("an unknown outcome whose read-back does not hold the sent phrases is an error, not a success", async () => {
    gateway.getSettings.mockResolvedValue([
      withBehaviour({ never_say_phrases: ["old"] }),
    ])
    gateway.updateSettings.mockRejectedValue(unknownOutcome())

    await expect(
      metaBusinessAgentService.updateBehaviour(request, {
        neverSayPhrases: ["free"],
      }),
    ).rejects.toMatchObject({ code: "metaBusinessAgentOutcomeUnknown" })
  })
})

describe("inferred owner labels after an audience change", () => {
  const scope = { workspaceId: WORKSPACE_ID, inboxId: INBOX_ID }
  const scheduled = {
    ...request,
    scheduleInferredOwnerLabelClear: mocks.schedule,
  }

  test("a successful audience change schedules the clear (off the request path)", async () => {
    gateway.updateSettings.mockResolvedValue(
      settings({ ai_audience: "ALLOWLISTED_ONLY" }),
    )
    await metaBusinessAgentService.changeAudience(scheduled, "testNumbersOnly")
    expect(mocks.schedule).toHaveBeenCalledWith(scope)
  })

  test("a rejected audience change schedules nothing", async () => {
    gateway.updateSettings.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )
    await expect(
      metaBusinessAgentService.changeAudience(scheduled, "everyone"),
    ).rejects.toBeDefined()
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  test("adding and removing a test number each schedule it", async () => {
    gateway.listAllowlist.mockResolvedValue([])
    gateway.addAllowlistEntry.mockResolvedValue(entry("a-1", "+84901234567"))
    gateway.deleteAllowlistEntry.mockResolvedValue(undefined)

    await metaBusinessAgentService.addTestNumber(scheduled, {
      phoneNumber: "+84901234567",
    })
    await metaBusinessAgentService.removeTestNumber(scheduled, "a-1")

    expect(mocks.schedule).toHaveBeenCalledTimes(2)
  })

  test("no-ops schedule nothing: an identity already listed, a 404 on remove, a rejected add", async () => {
    gateway.listAllowlist.mockResolvedValue([entry("a-1", "+84901234567")])
    await metaBusinessAgentService.addTestNumber(scheduled, {
      phoneNumber: "+84901234567",
    })
    gateway.deleteAllowlistEntry.mockRejectedValue(
      metaFailure("notFound", { httpStatusCode: 404 }),
    )
    await metaBusinessAgentService.removeTestNumber(scheduled, "a-1")
    gateway.listAllowlist.mockResolvedValue([])
    gateway.addAllowlistEntry.mockRejectedValue(
      metaFailure("noAccess", { httpStatusCode: 403 }),
    )
    await expect(
      metaBusinessAgentService.addTestNumber(scheduled, {
        phoneNumber: "+84901234568",
      }),
    ).rejects.toBeDefined()
    expect(mocks.schedule).not.toHaveBeenCalled()
  })

  test("a request without the port (a read path) changes nothing and does not fail", async () => {
    gateway.deleteAllowlistEntry.mockResolvedValue(undefined)
    await expect(
      metaBusinessAgentService.removeTestNumber(request, "a-1"),
    ).resolves.toBeUndefined()
  })

  test("a failure to schedule is logged and never fails the change that already happened", async () => {
    mocks.schedule.mockRejectedValue(new Error("redis down"))
    gateway.deleteAllowlistEntry.mockResolvedValue(undefined)

    await expect(
      metaBusinessAgentService.removeTestNumber(scheduled, "a-1"),
    ).resolves.toBeUndefined()
  })
})
