import type { IntelligenceOutput } from "@chatbotx.io/database/partials"
import type {
  ConversationEpisodeModel,
  ConversationIntelligenceSettingModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { beforeEach, expect, test, vi } from "vitest"

const r = vi.hoisted(() => ({
  pruneOrphans: vi.fn(),
  removeDetections: vi.fn(),
  removePendingCommitments: vi.fn(),
  activation: vi.fn(),
  sources: vi.fn(),
  episodesById: vi.fn(),
  analysesById: vi.fn(),
  retentionPage: vi.fn(),
  conversationPage: vi.fn(),
  analysisPage: vi.fn(),
  deleteAnalyses: vi.fn(),
  checkpoint: vi.fn(),
  workspace: vi.fn(),
  settings: vi.fn(),
  saveSettings: vi.fn(),
  disable: vi.fn(),
  current: vi.fn(),
  episode: vi.fn(),
  latest: vi.fn(),
  updateEpisode: vi.fn(),
  insertEpisode: vi.fn(),
  sourceAvailable: vi.fn(),
  activeLeaseCount: vi.fn(),
  automaticAnalysesSince: vi.fn(),
  nextVersion: vi.fn(),
  insertAnalysis: vi.fn(),
  recoverySettings: vi.fn(),
  due: vi.fn(),
  expired: vi.fn(),
  episodeAt: vi.fn(),
  conversation: vi.fn(),
  source: vi.fn(),
  freeze: vi.fn(),
  manual: vi.fn(),
  contactInbox: vi.fn(),
  stamp: vi.fn(),
}))
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    ...r,
    locked: (_id: string, callback: (tx: object) => unknown) => callback({}),
    lockedConversation: (
      _id: string,
      _conversationId: string,
      callback: (tx: object) => unknown,
    ) => callback({}),
  },
  customerIssueRepository: {
    removeDetections: r.removeDetections,
    removePendingCommitments: r.removePendingCommitments,
    pruneOrphans: r.pruneOrphans,
    knownIssues: async () => [],
    commitments: async () => [],
  },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findByOrFail: r.conversation },
}))
vi.mock("../src/message/service", () => ({
  messageService: {
    findWithAttachments: r.source,
    findManyForIntelligence: r.sources,
    stampIntelligenceAcceptance: r.stamp,
  },
}))
vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: { findByIdForWorkspace: r.contactInbox },
}))
vi.mock("../src/workspace-lifecycle/with-blocked-owner-guard", () => ({
  resolveWorkspaceFreezeReasonById: r.freeze,
}))
vi.mock("../src/conversation-intelligence/authorization", () => ({
  manualIntelligenceAuthorized: r.manual,
}))

import { invalidateCacheByTags } from "@chatbotx.io/redis"
import { sourceOf } from "../src/conversation-intelligence/policy"
import { conversationIntelligenceService as service } from "../src/conversation-intelligence/service"

let episode: ConversationEpisodeModel
let setting: ConversationIntelligenceSettingModel
let message: MessageModel
const output: IntelligenceOutput = {
  title: "Delivery",
  summary: "Waiting",
  refs: ["m1"],
  outcome: "WAITING_BUSINESS",
  priority: "HIGH",
  nextAction: null,
  intents: [],
}
const scope = { workspaceId: "1", conversationId: "2" }
const request = () => ({
  ...scope,
  episodeId: "3",
  expectedSettingsVersion: 1,
  expectedSourceRevision: 1,
  actor: "user:7",
})
const job = () => service.toJob(episode)
const result = () => ({
  output,
  model: "fixture",
  usage: { inputTokens: 1, outputTokens: 1 },
})
beforeEach(async () => {
  vi.resetAllMocks()
  const at = new Date("2026-12-01T00:00:00Z")
  setting = {
    workspaceId: "1",
    enabled: true,
    version: 1,
    activationVersion: 1,
    enabledAt: at,
    idleSeconds: 600,
    reasoning: "low",
    intents: [],
    orderedModels: [],
    id: "111",
    createdAt: at,
    updatedAt: at,
    intentDefaultsVersion: 1,
    retentionCursor: null,
    reconciledAt: null,
  }
  message = {
    id: "4",
    workspaceId: "1",
    conversationId: "2",
    contactInboxId: "5",
    createdAt: at,
    type: "message",
    messageType: "incoming",
    senderType: "contact",
    text: "Delivery",
    deletedAt: null,
    sendError: null,
  } as MessageModel
  episode = {
    id: "3",
    ...scope,
    contactId: "6",
    inboxId: "8",
    startedAt: at,
    lastEligibleAt: at,
    activationStartedAt: at,
    dueAt: at,
    autoDueAt: at,
    sourceRevision: 1,
    settingsVersion: 1,
    activationVersion: 1,
    attempts: 0,
    eligibleMessageCount: 1,
    jobState: "pending",
    sources: [await sourceOf(message, at.toISOString())],
    processingSnapshot: null,
    manualRequest: null,
    latestAnalysisId: null,
    closedAt: null,
    errorCode: null,
  } as ConversationEpisodeModel
  r.workspace.mockResolvedValue({
    id: "1",
    language: "en",
    scheduledDeletionAt: null,
  })
  r.activation.mockImplementation(async () => setting)
  r.removeDetections.mockResolvedValue(new Set())
  r.activeLeaseCount.mockResolvedValue(0)
  r.settings.mockImplementation(async () => setting)
  r.saveSettings.mockImplementation(async (value) =>
    Object.assign(setting, value),
  )
  r.current.mockImplementation(async () => episode)
  r.episodesById.mockImplementation(async () => [episode])
  r.analysesById.mockImplementation(async () => await r.retentionPage())
  r.episode.mockImplementation(async () => episode)
  r.updateEpisode.mockImplementation(async (_workspace, _id, patch) =>
    Object.assign(episode, patch),
  )
  r.insertEpisode.mockImplementation(async (value) => ({
    ...episode,
    ...value,
  }))
  r.insertAnalysis.mockImplementation(async (value) => ({ ...value, id: "9" }))
  r.nextVersion.mockResolvedValue(1)
  r.sourceAvailable.mockResolvedValue(true)
  r.activeLeaseCount.mockResolvedValue(0)
  r.automaticAnalysesSince.mockResolvedValue(0)
  r.conversation.mockResolvedValue({ id: "2", contactId: "6", sourceId: null })
  r.source.mockImplementation(async () => message)
  r.sources.mockImplementation(async () => [await r.source()].filter(Boolean))
  r.contactInbox.mockResolvedValue({ inboxId: "8", channel: "webchat" })
  r.freeze.mockResolvedValue({ freezeReason: null })
  r.manual.mockResolvedValue(true)
  r.checkpoint.mockResolvedValue(undefined)
  r.recoverySettings.mockResolvedValue([])
  r.due.mockResolvedValue([])
  r.expired.mockResolvedValue([])
  r.episodeAt.mockResolvedValue([])
})
async function claimJob() {
  const result = await service.claim(job())
  if (result.status !== "claimed") {
    throw new Error(`Expected claim, received ${result.status}`)
  }
  return result
}
function required<T>(value: T | null | undefined): T {
  if (!value) {
    throw new Error("Expected fixture result")
  }
  return value
}
test("settings enable establishes activation boundary and disable honors version", async () => {
  setting.enabled = false
  await service.updateSettings("1", {
    enabled: true,
    expectedVersion: 1,
    idleSeconds: 600,
    intents: ["Delivery"],
    orderedModels: [],
    reasoning: "low",
  })
  expect(setting).toMatchObject({
    enabled: true,
    activationVersion: 2,
    version: 2,
  })
  expect(setting.enabledAt?.getTime()).toBeGreaterThan(
    new Date("2026-12-01").getTime(),
  )
  await expect(service.disable("1", 1)).rejects.toMatchObject({
    httpStatusCode: 409,
  })
  await service.disable("1", 2)
  expect(r.disable).toHaveBeenCalled()
  r.freeze.mockResolvedValue({ freezeReason: "ownerBlocked" })
  await expect(service.assertWritable("1")).rejects.toMatchObject({
    httpStatusCode: 403,
  })
  await expect(service.assertWritable("1", true)).resolves.toBeUndefined()
})
test("activation reports on/off and keeps enabledAt after a disable", async () => {
  expect(await service.activation("1")).toEqual({
    enabled: true,
    enabledAt: setting.enabledAt,
  })
  setting.enabled = false
  expect(await service.activation("1")).toEqual({
    enabled: false,
    enabledAt: setting.enabledAt,
  })
  r.activation.mockResolvedValue(undefined)
  expect(await service.activation("1")).toEqual({
    enabled: false,
    enabledAt: null,
  })
})
test("settings writes drop the cached activation", async () => {
  setting.enabled = false
  await service.updateSettings("1", {
    enabled: true,
    expectedVersion: 1,
    idleSeconds: 600,
    intents: ["Delivery"],
    orderedModels: [],
    reasoning: "low",
  })
  expect(invalidateCacheByTags).toHaveBeenLastCalledWith([
    "conversation-intelligence-activation:1",
  ])
  vi.mocked(invalidateCacheByTags).mockClear()
  await service.disable("1", 2)
  expect(invalidateCacheByTags).toHaveBeenCalledExactlyOnceWith([
    "conversation-intelligence-activation:1",
  ])
})
test("acceptStored re-reads the stored message, stamping it first when asked", async () => {
  const stored = liveMessage()
  r.source.mockResolvedValue(stored)
  const ref = {
    workspaceId: "1",
    messageId: stored.id,
    createdAt: stored.createdAt.toISOString(),
  }
  expect(await service.acceptStored(ref)).toMatchObject({ workspaceId: "1" })
  expect(r.source).toHaveBeenCalledWith({
    consistentRead: true,
    workspaceId: "1",
    id: stored.id,
    createdAt: stored.createdAt,
  })
  expect(r.stamp).not.toHaveBeenCalled()
  r.stamp.mockResolvedValue(stored)
  await service.acceptStored({ ...ref, stampAt: "2026-12-01T01:00:00.000Z" })
  expect(r.stamp).toHaveBeenCalledWith(
    { workspaceId: "1", id: stored.id, createdAt: stored.createdAt },
    new Date("2026-12-01T01:00:00.000Z"),
  )
  r.source.mockResolvedValue(null)
  expect(await service.acceptStored(ref)).toBeNull()
  setting.enabled = false
  r.source.mockClear()
  expect(await service.acceptStored(ref)).toBeNull()
  expect(r.source).not.toHaveBeenCalled()
})
test("accept skips the settings lookup when the cached activation is off", async () => {
  setting.enabled = false
  expect(await service.accept(message)).toBeNull()
  expect(r.conversation).not.toHaveBeenCalled()
})
test.each([
  { activationVersion: 2 },
  { sourceRevision: 2 },
  { jobState: "completed" },
  { attempts: 3 },
  { dueAt: new Date("2099-01-01") },
])("claim refuses stale or ineligible work: %j", async (patch) => {
  const queued = job()
  Object.assign(episode, patch)
  expect((await service.claim(queued)).status).toBe(
    "sourceRevision" in patch || "dueAt" in patch ? "reschedule" : "inactive",
  )
  expect(r.updateEpisode).not.toHaveBeenCalled()
})
test("claim fences disabled settings, active leases, removed sources and revoked manual permission", async () => {
  setting.enabled = false
  expect((await service.claim(job())).status).toBe("inactive")
  setting.enabled = true
  r.activeLeaseCount.mockResolvedValue(2)
  expect((await service.claim(job())).status).toBe("slotsFull")
  r.activeLeaseCount.mockResolvedValue(0)
  r.sourceAvailable.mockResolvedValue(false)
  expect((await service.claim(job())).status).toBe("inactive")
  expect(episode.errorCode).toBe("sourceUnavailable")
  r.sourceAvailable.mockResolvedValue(true)
  episode.manualRequest = {
    at: new Date().toISOString(),
    actor: "user:7",
    sourceRevision: 1,
    settingsVersion: 1,
  }
  r.manual.mockResolvedValue(false)
  episode.jobState = "pending"
  episode.autoDueAt = new Date(Date.now() + 60_000)
  expect((await service.claim(job())).status).toBe("reschedule")
  expect(episode.manualRequest).toBeNull()
})
test("the final automatic slot waits for a concurrent lease to settle", async () => {
  r.automaticAnalysesSince.mockResolvedValue(1999)
  r.activeLeaseCount.mockResolvedValue(1)
  expect((await service.claim(job())).status).toBe("slotsFull")
  expect(episode.attempts).toBe(0)
  r.activeLeaseCount.mockResolvedValue(0)
  expect((await service.claim(job())).status).toBe("claimed")
})
test("the daily automatic limit defers the episode without spending an attempt; a manual request still runs", async () => {
  r.automaticAnalysesSince.mockResolvedValue(2000)
  const before = Date.now()
  expect((await service.claim(job())).status).toBe("dailyLimit")
  expect(episode.errorCode).toBe("dailyLimit")
  expect(episode.attempts).toBe(0)
  expect(episode.jobState).toBe("pending")
  expect(episode.dueAt.getTime()).toBeGreaterThanOrEqual(before + 3_600_000)
  expect(r.automaticAnalysesSince).toHaveBeenCalledWith(
    "1",
    expect.any(Date),
    2000,
    expect.anything(),
  )
  episode.dueAt = new Date(Date.now() - 1000)
  episode.manualRequest = {
    at: new Date().toISOString(),
    actor: "member:7",
    sourceRevision: 1,
    settingsVersion: 1,
  }
  const claim = await claimJob()
  expect(claim.lease.origin).toBe("manual")
})

test("lease is exclusive and failure cannot overwrite a different lease or source revision", async () => {
  const claim = await claimJob()
  expect(episode.attempts).toBe(1)
  expect((await service.claim(job())).status).toBe("inactive")
  await service.fail(job(), { ...claim.lease, id: "other" }, "providerError")
  expect(episode.jobState).toBe("running")
  episode.sourceRevision = 2
  await service.fail(job(), claim.lease, "providerError")
  expect(episode.processingSnapshot).toBeNull()
  expect(episode.jobState).toBe("running")
})
test("failed model work keeps attempt budget and exposes retry state", async () => {
  const claim = await claimJob()
  await service.fail(job(), claim.lease, "providerError")
  expect(episode).toMatchObject({
    attempts: 1,
    jobState: "failed",
    errorCode: "providerError",
    processingSnapshot: null,
  })
})
test("manual request queues once, returns running and reuses completed analysis without provider readiness", async () => {
  const readiness = vi.fn()
  expect(
    (await service.request({ ...request(), assertModelReady: readiness }))
      .disposition,
  ).toBe("queued")
  expect(readiness).toHaveBeenCalledTimes(1)
  const claim = await claimJob()
  expect(claim.lease.origin).toBe("manual")
  expect((await service.request(request())).disposition).toBe("running")
  episode.latestAnalysisId = "9"
  r.latest.mockResolvedValue({ id: "9", sourceRevision: 1, settingsVersion: 1 })
  readiness.mockRejectedValue(new Error("provider disconnected"))
  expect(
    (await service.request({ ...request(), assertModelReady: readiness }))
      .disposition,
  ).toBe("reused")
  expect(readiness).toHaveBeenCalledTimes(1)
})
test("manual refuses version conflicts and missing sources", async () => {
  await expect(
    service.request({ ...request(), expectedSourceRevision: 2 }),
  ).rejects.toMatchObject({ httpStatusCode: 409 })
  r.sourceAvailable.mockResolvedValue(false)
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "sourceUnavailable" },
  })
  setting.enabled = false
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "disabled" },
  })
  setting.enabled = true
  episode.activationVersion = 2
  await expect(service.request(request())).rejects.toMatchObject({
    data: { reason: "empty" },
  })
})
test("completed analysis persists immutable source coverage and rejects foreign references", async () => {
  const claim = await claimJob()
  await expect(
    service.finish(job(), claim.lease, {
      ...result(),
      output: { ...output, refs: ["m99"] },
    }),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  await expect(
    service.finish(job(), claim.lease, {
      ...result(),
      details: {
        issues: [],
        commitments: [],
        findings: [],
        topics: [],
        evaluations: [],
        sentiment: "MIXED",
        improvements: [{ suggestion: "Confirm the order", refs: ["m99"] }],
      },
    }),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  const finding = {
    title: "Asked for the size three times",
    reason: "The bot repeated the question",
    priority: "LOW",
    status: "OPEN",
    suggestedAction: null,
    refs: ["m1"],
  }
  const withFinding = (code: string) => ({
    ...result(),
    details: {
      issues: [],
      commitments: [],
      topics: [],
      evaluations: [],
      sentiment: "MIXED",
      improvements: [],
      findings: [{ ...finding, code }],
    },
  })
  // Finding codes are fixed: an unknown one is invalid model output.
  await expect(
    service.finish(job(), claim.lease, withFinding("SLOW_REPLY")),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  const analysis = required(await service.finish(job(), claim.lease, result()))
  expect(analysis).toMatchObject({
    id: "9",
    versionNo: 1,
    coverage: { included: 1, omitted: 0, partial: false },
  })
  expect(episode).toMatchObject({
    latestAnalysisId: "9",
    jobState: "completed",
    processingSnapshot: null,
  })
  expect(await service.finish(job(), claim.lease, result())).toBeNull()
})
test.each([
  "disabled",
  "newRevision",
  "expired",
  "removedSource",
  "revokedManual",
])("finish discards obsolete result: %s", async (reason) => {
  const claim = await claimJob()
  if (reason === "disabled") {
    setting.enabled = false
  }
  if (reason === "newRevision") {
    episode.sourceRevision = 2
  }
  if (reason === "expired") {
    claim.lease.until = "2020-01-01T00:00:00Z"
  }
  if (reason === "removedSource") {
    r.source.mockResolvedValue(null)
  }
  if (reason === "revokedManual") {
    claim.lease.origin = "manual"
    r.manual.mockResolvedValue(false)
  }
  expect(await service.finish(job(), claim.lease, result())).toBeNull()
  expect(r.insertAnalysis).not.toHaveBeenCalled()
  expect(episode.processingSnapshot).toBeNull()
})
test("preview distinguishes disabled, empty, unavailable, spent and reusable states", async () => {
  expect((await service.get(scope)).preview.included).toBe(1)
  setting.enabled = false
  expect((await service.get(scope)).preview.blockedReason).toBe("disabled")
  setting.enabled = true
  episode.activationVersion = 2
  expect((await service.get(scope)).preview.blockedReason).toBe("empty")
  episode.activationVersion = 1
  r.source.mockResolvedValue(null)
  expect((await service.get(scope)).preview.blockedReason).toBe(
    "sourceUnavailable",
  )
  r.source.mockResolvedValue(message)
  episode.attempts = 3
  // Spent attempts never block Analyze now: it starts a new budget.
  expect((await service.get(scope)).preview.blockedReason).toBeNull()
  episode.latestAnalysisId = "9"
  r.latest.mockResolvedValue({
    id: "9",
    output,
    sources: episode.sources,
    sourceRevision: 1,
    settingsVersion: 1,
  })
  expect((await service.get(scope)).preview.charge).toBe("none")
})
test("source validation rejects edited, removed and cross-conversation evidence", async () => {
  expect(await service.readSources(episode, episode.sources)).toHaveLength(1)
  message.text = "Edited"
  expect(await service.readSources(episode, episode.sources)).toBeNull()
  message.text = "Delivery"
  message.conversationId = "other"
  expect(await service.readSources(episode, episode.sources)).toBeNull()
  r.source.mockResolvedValue(null)
  expect(await service.readSources(episode, episode.sources)).toBeNull()
})
test("empty storage scans do not create work", async () => {
  expect(await service.dueJobs()).toEqual([])
  await service.reconcileStorage()
  expect(r.updateEpisode).not.toHaveBeenCalled()
})

function liveMessage(at = "2026-12-01T01:00:00Z") {
  message.id = "10"
  message.contentAttributes = {
    _conversationIntelligence: {
      acceptedAt: at,
      sourceSentAt: null,
      origin: "live",
    },
  }
  return message
}
test("accepted live message extends current episode once and advances idle deadline", async () => {
  const first = required(await service.accept(liveMessage()))
  expect(first.sourceRevision).toBe(2)
  expect(episode.sources).toHaveLength(2)
  expect(episode.dueAt).toEqual(new Date("2026-12-01T01:10:00Z"))
  expect(await service.accept(message)).toBeNull()
  expect(episode.sourceRevision).toBe(2)
})
test("first live message creates an episode and idle gap closes the old episode", async () => {
  r.current.mockResolvedValue(null)
  expect(await service.accept(liveMessage())).not.toBeNull()
  expect(r.insertEpisode).toHaveBeenCalledWith(
    expect.objectContaining({
      activationVersion: 1,
      sourceRevision: 1,
      contactId: "6",
      inboxId: "8",
    }),
    expect.anything(),
  )
  r.current.mockImplementation(async () => episode)
  await service.accept(liveMessage("2026-12-03T00:00:00Z"))
  expect(r.updateEpisode).toHaveBeenCalledWith(
    "1",
    "3",
    expect.objectContaining({ closeReason: "idleGap" }),
    expect.anything(),
  )
})
test("activation changes and already closed episodes create fresh episodes", async () => {
  episode.activationVersion = 0
  await service.accept(liveMessage())
  expect(r.updateEpisode).toHaveBeenCalledWith(
    "1",
    "3",
    expect.objectContaining({ closeReason: "activationChanged" }),
    expect.anything(),
  )
  episode.closedAt = new Date()
  await service.accept(liveMessage())
  expect(r.insertEpisode).toHaveBeenCalledTimes(2)
})
test("non-live, ineligible and SMTP messages never schedule analysis", async () => {
  message.text = " "
  expect(await service.accept(message)).toBeNull()
  message.text = "Delivery"
  expect(await service.accept(message)).toBeNull()
  liveMessage()
  r.contactInbox.mockResolvedValue({ channel: "smtp" })
  expect(await service.accept(message)).toBeNull()
  r.contactInbox.mockResolvedValue(null)
  expect(await service.accept(message)).toBeNull()
  r.contactInbox.mockResolvedValue({ channel: "webchat", inboxId: "8" })
  setting.enabled = false
  expect(await service.accept(message)).toBeNull()
  setting.enabled = true
  r.workspace.mockResolvedValue({ scheduledDeletionAt: new Date() })
  await expect(service.accept(message)).rejects.toMatchObject({
    httpStatusCode: 409,
  })
})
test("late messages displaced from bounded context cannot increment revision", async () => {
  const source = required(episode.sources[0])
  episode.sources = Array.from({ length: 100 }, (_, index) => ({
    ...source,
    id: String(1000 + index),
    acceptedAt: "2026-12-01T02:00:00Z",
  }))
  expect(await service.accept(liveMessage())).toBeNull()
  expect(episode.sourceRevision).toBe(1)
})
test("due scan reconciles settings and edited sources instead of stale snapshots", async () => {
  r.due.mockResolvedValue([{ episode }])
  setting.version = 2
  expect(await service.dueJobs()).toHaveLength(1)
  expect(episode.settingsVersion).toBe(2)
  message.text = "Updated source"
  await service.dueJobs()
  expect(episode.sourceRevision).toBe(2)
  expect(episode.latestAnalysisId).toBeNull()
  r.source.mockResolvedValue(null)
  await service.dueJobs()
  expect(episode).toMatchObject({
    jobState: "invalidated",
    errorCode: "sourceUnavailable",
    sources: [],
  })
  setting.enabled = false
  expect(await service.dueJobs()).toEqual([])
})
test("retention deletes source-invalid analyses and records a bounded checkpoint", async () => {
  r.recoverySettings.mockResolvedValue([setting])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  r.source.mockResolvedValue(null)
  await service.reconcileStorage()
  expect(r.deleteAnalyses).toHaveBeenCalledWith("1", ["9"], expect.anything())
  // Pending AI-only commitments go first; handled ones survive the FK set null.
  expect(r.removePendingCommitments).toHaveBeenCalledWith(
    "1",
    ["9"],
    expect.anything(),
  )
  expect(r.removePendingCommitments.mock.invocationCallOrder[0]).toBeLessThan(
    r.deleteAnalyses.mock.invocationCallOrder[0] ?? 0,
  )
  expect(r.checkpoint).toHaveBeenCalledWith(
    "1",
    1,
    expect.objectContaining({ retentionCursor: null }),
    setting.reconciledAt,
  )
})

test("retention preserves analyses and checkpoint when shard lookup fails", async () => {
  episode.latestAnalysisId = "9"
  r.recoverySettings.mockResolvedValue([setting])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  // Legacy findById swallows the shard error, whereas the batch rejects.
  r.source.mockResolvedValue(null)
  r.sources.mockRejectedValue(new Error("offline"))
  const failed = vi.fn()
  await service.reconcileStorage().catch(failed)
  expect(r.deleteAnalyses).not.toHaveBeenCalled()
  expect(r.pruneOrphans).not.toHaveBeenCalled()
  expect(r.updateEpisode).not.toHaveBeenCalled()
  expect(r.checkpoint).toHaveBeenCalledWith(
    "1",
    setting.version,
    expect.objectContaining({
      retentionCursor: setting.retentionCursor,
      reconciledAt: expect.any(Date),
    }),
    setting.reconciledAt,
  )
  expect(failed).toHaveBeenCalled()
  expect(episode.latestAnalysisId).toBe("9")
})
test("replaying December 25 and 28 preserves the completed second episode", async () => {
  const first = { ...liveMessage("2026-12-25T00:00:00Z"), id: "1" }
  const second = { ...liveMessage("2026-12-28T00:00:00Z"), id: "2" }
  const startedAt = new Date("2026-12-28T00:00:00Z")
  Object.assign(episode, {
    startedAt,
    lastEligibleAt: startedAt,
    jobState: "completed",
    sources: [await sourceOf(second, startedAt.toISOString())],
  })
  // The acceptance retry job replays stored messages through accept().
  for (let replay = 0; replay < 2; replay++) {
    expect(await service.accept(first)).toBeNull()
    expect(await service.accept(second)).toBeNull()
  }
  expect(episode.sources.map((source) => source.id)).toEqual(["2"])
  expect(episode).toMatchObject({ sourceRevision: 1, jobState: "completed" })
  expect(r.updateEpisode).not.toHaveBeenCalled()
})

test("a queued customer message older than the episode its answer opened joins it", async () => {
  const at = new Date("2026-12-02T00:00:00Z")
  const reply = { ...message, id: "20", senderType: "bot" } as MessageModel
  Object.assign(episode, {
    startedAt: at,
    lastEligibleAt: at,
    sources: [await sourceOf(reply, at.toISOString())],
  })
  const late = liveMessage("2026-12-01T23:59:58Z")
  const queued = required(await service.accept(late))
  expect(queued.sourceRevision).toBe(2)
  expect(r.insertEpisode).not.toHaveBeenCalled()
  expect(episode.sources.map((source) => source.id)).toEqual(["10", "20"])
  expect(episode.startedAt).toEqual(new Date("2026-12-01T23:59:58Z"))
  // The idle time still counts from the newest message.
  expect(episode.dueAt).toEqual(new Date("2026-12-02T00:10:00Z"))
  expect(await service.accept(late)).toBeNull()
  expect(episode.sourceRevision).toBe(2)

  // An earlier episode that covers the time already had its chance to record it.
  r.episodeAt.mockResolvedValue([
    { id: "1", lastEligibleAt: new Date("2026-12-01T12:00:00Z") },
  ])
  expect(
    await service.accept({ ...liveMessage("2026-12-01T11:00:00Z"), id: "11" }),
  ).toBeNull()
  // A day before the episode is another session.
  r.episodeAt.mockResolvedValue([])
  episode.startedAt = new Date("2026-12-03T00:00:00Z")
  expect(
    await service.accept({ ...liveMessage("2026-12-02T00:00:00Z"), id: "12" }),
  ).toBeNull()
  expect(
    await service.accept({ ...liveMessage("2026-12-02T00:00:01Z"), id: "13" }),
  ).not.toBeNull()
})
test("late arrivals inside the open interval join once and exactly 24 hours starts another episode", async () => {
  episode.lastEligibleAt = new Date("2026-12-01T03:00:00Z")
  expect(await service.accept(liveMessage())).not.toBeNull()
  expect(await service.accept(message)).toBeNull()
  expect(episode.lastEligibleAt.getUTCHours()).toBe(3)
  await service.accept({ ...liveMessage("2026-12-02T03:00:00Z"), id: "12" })
  expect(r.insertEpisode).toHaveBeenCalledTimes(1)
})
test("a replay outside the 100 message window does not reset attempts", async () => {
  for (let index = 0; index < 100; index++) {
    await service.accept({ ...liveMessage(), id: String(100 + index) })
  }
  episode.attempts = 2
  expect(episode.sources).toHaveLength(100)
  expect(
    await service.accept({ ...liveMessage("2026-12-01T00:00:00Z"), id: "4" }),
  ).toBeNull()
  expect(episode).toMatchObject({ sourceRevision: 101, attempts: 2 })
})
test("a second read can disprove a missing source before retention writes", async () => {
  r.recoverySettings.mockResolvedValue([setting])
  r.retentionPage.mockResolvedValue([
    { id: "9", episodeId: "3", sources: episode.sources },
  ])
  r.sources.mockResolvedValueOnce([])
  await service.reconcileStorage()
  expect(r.deleteAnalyses).not.toHaveBeenCalled()
  expect(r.sources).toHaveBeenCalledTimes(2)
})
test.each([
  1, 3,
])("crash after attempt %i expires once, late completion cannot commit", async (attempt) => {
  vi.useFakeTimers()
  try {
    episode.attempts = attempt - 1
    const claim = await claimJob()
    const crashed = structuredClone(episode)
    r.expired.mockResolvedValue([crashed])
    vi.advanceTimersByTime(150_000)
    await service.dueJobs()
    await service.dueJobs()
    expect(episode.jobState).toBe(attempt === 3 ? "failed" : "pending")
    expect(episode.processingSnapshot).toBeNull()
    if (attempt === 3) {
      expect(episode.errorCode).toBe("attemptBudgetExhausted")
      expect((await service.claim(job())).status).toBe("inactive")
    }
    expect(await service.finish(job(), claim.lease, result())).toBeNull()
    expect(r.insertAnalysis).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

test("an evicted replay stays outside a previously full window after retention shrinks it", async () => {
  episode.eligibleMessageCount = 99
  episode.sources = [
    await sourceOf({ ...message, id: "10" }, episode.startedAt.toISOString()),
  ]
  expect(
    await service.accept({
      ...liveMessage(episode.startedAt.toISOString()),
      id: "9",
    }),
  ).toBeNull()
  expect(r.updateEpisode).not.toHaveBeenCalled()
})
test("the final expired lease ignores a late provider failure", async () => {
  episode.attempts = 2
  const { lease } = await claimJob()
  lease.until = "2020-01-01T00:00:00Z"
  await service.fail(job(), lease, "providerError")
  expect(episode).toMatchObject({
    jobState: "failed",
    errorCode: "attemptBudgetExhausted",
    processingSnapshot: null,
    manualRequest: null,
  })
})
test("source windows deduplicate IDs and timestamp pairs before dispatching shard batches", async () => {
  const refs = Array.from({ length: 501 }, (_, index) => ({
    ...required(episode.sources[0]),
    id: String(index + 1),
  }))
  await service.sourceBatch("1", [...refs, ...refs])
  expect(r.sources).toHaveBeenCalledTimes(2)
  expect(r.sources.mock.calls[0]?.[1]).toHaveLength(500)
  expect(r.sources.mock.calls[1]?.[1]).toHaveLength(1)
})

test("an edit during initial inference schedules the refreshed revision without a new message", async () => {
  const claimed = await claimJob()
  const updated = { ...message, text: "updated while running" }
  r.sources.mockResolvedValue([updated])
  expect(await service.finish(job(), claimed.lease, result())).toBeNull()
  expect(episode).toMatchObject({
    sourceRevision: 2,
    attempts: 0,
    jobState: "pending",
    processingSnapshot: null,
    latestAnalysisId: null,
  })
  expect(await service.context(episode)).toMatchObject([{ text: updated.text }])
  episode.dueAt = new Date(0)
  const next = await claimJob()
  expect(await service.finish(job(), next.lease, result())).toMatchObject({
    sourceRevision: 2,
  })
})
test("disabled acceptance avoids loading conversation and contact inbox", async () => {
  setting.enabled = false
  expect(await service.accept(liveMessage())).toBeNull()
  expect(r.conversation).not.toHaveBeenCalled()
  expect(r.contactInbox).not.toHaveBeenCalled()
  expect(r.workspace).not.toHaveBeenCalled()
})
test("a deterministic issue limit ends this revision without another inference", async () => {
  const claimed = await claimJob()
  await service.fail(job(), claimed.lease, "tooManyOccurrences")
  expect(episode).toMatchObject({
    jobState: "invalidated",
    processingSnapshot: null,
    attempts: 1,
  })
  expect((await service.claim(job())).status).toBe("inactive")
})

test("ten failed retention pages rotate so the eleventh workspace can progress", async () => {
  const workspaces = Array.from({ length: 11 }, (_, i) => ({
    ...setting,
    workspaceId: String(i + 1),
    reconciledAt: null as Date | null,
  }))
  r.recoverySettings.mockImplementation(async () =>
    workspaces
      .toSorted((a, b) => Number(a.reconciledAt) - Number(b.reconciledAt))
      .slice(0, 10),
  )
  r.checkpoint.mockImplementation(async (id, _, patch) =>
    Object.assign(
      required(workspaces.find((row) => row.workspaceId === id)),
      patch,
    ),
  )
  r.retentionPage.mockRejectedValue(new Error("offline"))
  await expect(service.reconcileStorage()).rejects.toThrow()
  await expect(service.reconcileStorage()).rejects.toThrow()
  expect(r.retentionPage).toHaveBeenCalledWith("11", setting.retentionCursor)
})

test("a workspace runs two analyses at once and refuses the third", async () => {
  r.activeLeaseCount.mockResolvedValue(1)
  expect((await service.claim(job())).status).toBe("claimed")
  episode.processingSnapshot = null
  episode.jobState = "pending"
  r.activeLeaseCount.mockResolvedValue(2)
  expect((await service.claim(job())).status).toBe("slotsFull")
})

test("a bot-only episode is kept as context but never scheduled, claimed or requested", async () => {
  const bot = await sourceOf(
    { ...message, senderType: "bot", messageType: "outgoing" },
    episode.startedAt.toISOString(),
  )
  expect(bot.role).toBe("bot")
  episode.sources = [bot]
  const broadcast = {
    ...liveMessage("2026-12-01T00:30:00Z"),
    id: "20",
    senderType: "bot",
    messageType: "outgoing",
  } as MessageModel
  expect(await service.accept(broadcast)).toBeNull()
  // Stored for context: the customer's reply will see what it answers.
  expect(episode.sources.map((source) => source.id)).toContain("20")
  expect((await service.claim(job())).status).toBe("inactive")
  await expect(
    service.request({
      ...request(),
      expectedSourceRevision: episode.sourceRevision,
    }),
  ).rejects.toMatchObject({ data: { reason: "empty" } })
  // The customer answers: the episode now schedules an analysis.
  expect(
    await service.accept({ ...liveMessage("2026-12-01T00:40:00Z"), id: "21" }),
  ).not.toBeNull()
})

test("nextDue fills only the workspace's free slots", async () => {
  r.activeLeaseCount.mockResolvedValue(2)
  expect(await service.nextDue("1")).toEqual([])
  expect(r.due).not.toHaveBeenCalled()
  r.activeLeaseCount.mockResolvedValue(1)
  r.due.mockResolvedValue([{ episode }])
  expect(await service.nextDue("1")).toEqual([job()])
  expect(r.due).toHaveBeenCalledWith(1, "1")
})

test("releaseBusy refunds the attempt of the lease it still holds", async () => {
  const claim = await claimJob()
  expect(episode.attempts).toBe(1)
  await service.releaseBusy(job(), { ...claim.lease, id: "other" })
  expect(episode.processingSnapshot?.id).toBe(claim.lease.id)
  await service.releaseBusy(job(), claim.lease)
  expect(episode).toMatchObject({
    processingSnapshot: null,
    attempts: 0,
    jobState: "pending",
  })
})

test("a manual request restarts a spent budget and keeps one still in use", async () => {
  Object.assign(episode, {
    attempts: 3,
    jobState: "failed",
    errorCode: "providerError",
  })
  expect((await service.request(request())).disposition).toBe("queued")
  expect(episode).toMatchObject({
    attempts: 0,
    jobState: "pending",
    errorCode: null,
  })
  expect((await claimJob()).lease.attempt).toBe(1)
  Object.assign(episode, {
    attempts: 2,
    jobState: "failed",
    processingSnapshot: null,
  })
  await service.request(request())
  expect(episode.attempts).toBe(2)
})

test("changed settings restart a spent budget; unchanged ones leave it spent", async () => {
  Object.assign(episode, { attempts: 3, jobState: "failed" })
  r.due.mockResolvedValue([{ episode }])
  r.expired.mockResolvedValue([])
  expect(await service.dueJobs()).toEqual([])
  expect(episode.attempts).toBe(3)
  setting.version = 2
  expect(await service.dueJobs()).toHaveLength(1)
  expect(episode).toMatchObject({
    attempts: 0,
    settingsVersion: 2,
    jobState: "pending",
  })
})

test.each([
  "quotaExceeded",
  "modelUnavailable",
] as const)("%s on the last attempt is retried later without spending it", async (reason) => {
  // An earlier attempt is spent: the next one falls back to the next model.
  const early = await claimJob()
  await service.fail(job(), early.lease, reason)
  expect(episode.attempts).toBe(1)
  Object.assign(episode, { attempts: 2, dueAt: new Date(0) })
  const last = await claimJob()
  expect(last.lease.attempt).toBe(3)
  await service.fail(job(), last.lease, reason)
  expect(episode).toMatchObject({
    attempts: 2,
    jobState: "failed",
    errorCode: reason,
  })
  expect(episode.dueAt.getTime()).toBeGreaterThan(Date.now() + 3_500_000)
  episode.dueAt = new Date(0)
  expect((await claimJob()).lease.id).not.toBe(last.lease.id)
})

test("future work precedes the slot check, but invalidated and leased episodes stop", async () => {
  r.activeLeaseCount.mockResolvedValue(2)
  const stale = job()
  episode.sourceRevision++
  episode.dueAt = new Date(Date.now() + 60_000)
  expect(await service.claim(stale)).toEqual({
    status: "reschedule",
    job: job(),
  })
  episode.jobState = "invalidated"
  expect((await service.claim(stale)).status).toBe("inactive")
  expect(r.activeLeaseCount).not.toHaveBeenCalled()
  episode.jobState = "pending"
  episode.dueAt = new Date(0)
  expect((await service.claim(stale)).status).toBe("slotsFull")
  r.activeLeaseCount.mockResolvedValue(0)
  expect(await service.claim(stale)).toEqual({
    status: "reschedule",
    job: job(),
  })
  await claimJob()
  episode.jobState = "pending"
  expect((await service.claim(stale)).status).toBe("inactive")
})

test("manual then automatic resets the timer, and the reverse accelerates the latest revision", async () => {
  setting.idleSeconds = 900
  const manual = await service.request(request())
  const next = required(
    await service.accept({ ...liveMessage("2026-12-01T00:03:00Z"), id: "5" }),
  )
  expect(episode.manualRequest).toBeNull()
  expect(next.dueAt).toBe("2026-12-01T00:18:00.000Z")
  expect(await service.claim(manual.job)).toEqual({
    status: "reschedule",
    job: next,
  })
  r.sources.mockResolvedValue([
    { ...message, id: "4" },
    { ...message, id: "5" },
  ])
  await service.request({
    ...request(),
    expectedSourceRevision: next.sourceRevision,
  })
  expect((await claimJob()).lease.origin).toBe("manual")
})

test.each([
  "finish",
  "fail",
  "busy",
])("a new message during %s preserves the new budget and remaining idle delay", async (path) => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date("2026-12-01T00:03:00Z"))
    episode.attempts = 1
    const old = job()
    const claim = await claimJob()
    const snapshot = structuredClone(claim.episode)
    const next = await service.accept({
      ...liveMessage(new Date().toISOString()),
      id: "5",
    })
    vi.advanceTimersByTime(120_000)
    if (path === "finish") {
      expect(
        await service.finish(old, claim.lease, result(), snapshot),
      ).toBeNull()
    } else if (path === "fail") {
      expect(await service.fail(old, claim.lease, "providerError")).toBe(
        "superseded",
      )
    } else {
      expect(await service.releaseBusy(old, claim.lease)).toBe("superseded")
    }
    expect(await service.futureJob(old)).toEqual(next)
    expect(episode.dueAt.getTime() - Date.now()).toBe(480_000)
    expect(episode.attempts).toBe(0)
    expect(r.insertAnalysis).not.toHaveBeenCalled()
    vi.advanceTimersByTime(480_000)
    expect(await service.futureJob(old)).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test("one review covers pending sources and historical analyses, including an evicted message", async () => {
  const second = { ...message, id: "5" }
  const historical = { ...message, id: "6" }
  episode.sources.push(await sourceOf(second, episode.startedAt.toISOString()))
  const past = {
    id: "9",
    episodeId: "3",
    sourceRevision: 1,
    sources: [await sourceOf(historical, episode.startedAt.toISOString())],
  }
  r.conversationPage.mockImplementation(async () => [structuredClone(episode)])
  r.analysisPage.mockResolvedValueOnce([past]).mockResolvedValue([])
  r.analysesById.mockResolvedValue([past])
  r.sources.mockResolvedValue([{ ...second, text: "changed" }])
  await service.reconcileConversation(scope)
  expect(r.conversationPage).toHaveBeenCalledWith("1", "2", undefined)
  expect(r.deleteAnalyses).toHaveBeenCalledWith("1", ["9"], expect.anything())
  expect(episode.sourceRevision).toBe(2)
  expect(episode.sources).toHaveLength(1)
  expect(invalidateCacheByTags).toHaveBeenCalled()
  await service.reconcileConversation(scope)
  expect(episode.sourceRevision).toBe(2)
  expect(r.deleteAnalyses).toHaveBeenCalledTimes(1)
})
