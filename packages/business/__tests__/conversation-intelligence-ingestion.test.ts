import {
  commitmentCandidate,
  type IntelligenceDetails,
} from "@chatbotx.io/database/partials"
import type {
  ConversationAnalysisModel,
  ConversationEpisodeModel,
  CustomerIssueOccurrenceModel,
} from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { aggregateIssueOccurrences } from "../src/conversation-intelligence/issue-outcome"

const repo = vi.hoisted(() => ({
  episodeOccurrence: vi.fn(),
  updateOccurrence: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  event: vi.fn(),
  firstResolution: vi.fn(),
  matching: vi.fn(),
  insert: vi.fn(),
  insertOccurrence: vi.fn(),
  commitments: vi.fn(),
  insertCommitment: vi.fn(),
  updateCommitment: vi.fn(),
  outcomeSources: vi.fn(),
  knownIssues: vi.fn(),
  episodeOccurrences: vi.fn(),
  removeOccurrences: vi.fn(),
  removeWithdrawnCommitments: vi.fn(),
  pruneOrphans: vi.fn(),
  staffHandled: vi.fn(),
  moveSources: vi.fn(),
  analysesById: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  customerIssueRepository: repo,
  conversationIntelligenceRepository: { analysesById: repo.analysesById },
}))

import {
  confirmedByCustomer,
  ingestIntelligenceIssues,
  knownEpisodeFindings,
  restoreRetainedIssue,
} from "../src/conversation-intelligence/issue-ingestion"

// Opaque transaction identity passed through to the repository test doubles.
const tx = {} as Parameters<typeof ingestIntelligenceIssues>[3]
const episode = {
  id: "10",
  workspaceId: "1",
  contactId: "2",
  inboxId: "3",
  startedAt: new Date("2026-12-01"),
} as ConversationEpisodeModel
const analysis = {
  id: "20",
  analyzedAt: new Date("2026-12-02"),
  sources: [{ createdAt: "2026-12-01T01:00:00Z" }],
} as ConversationAnalysisModel
const candidate = {
  key: "delivery",
  businessKey: "Order-1",
  intent: "Delivery",
  title: "Delivery delayed",
  outcome: "WAITING_BUSINESS" as const,
  priority: "HIGH" as const,
  customerConfirmed: false,
  refs: ["m1"],
}
const details = (
  patch: Partial<IntelligenceDetails> = {},
): IntelligenceDetails => ({
  issues: [candidate],
  commitments: [],
  sentiment: "UNKNOWN",
  topics: [],
  findings: [],
  evaluations: [],
  ...patch,
})
const occurrence = (
  id: string,
  key: string,
  outcome: string,
  patch: Partial<CustomerIssueOccurrenceModel> = {},
) =>
  ({
    id,
    episodeId: "10",
    analysisId: "20",
    candidateKey: key,
    outcome,
    priority: "HIGH",
    customerConfirmed: false,
    ...patch,
  }) as CustomerIssueOccurrenceModel
beforeEach(() => {
  vi.resetAllMocks()
  repo.matching.mockResolvedValue({ holders: [], proposal: null })
  repo.commitments.mockResolvedValue([])
  repo.insert.mockResolvedValue({ id: "30" })
  repo.get.mockResolvedValue({ id: "30", version: 1, firstResolvedAt: null })
  repo.insertOccurrence.mockResolvedValue({ id: "40" })
  repo.outcomeSources.mockResolvedValue([
    occurrence(
      "40",
      JSON.stringify(["BUSINESS", "order-1"]),
      "WAITING_BUSINESS",
    ),
  ])
  repo.firstResolution.mockResolvedValue(null)
  repo.knownIssues.mockResolvedValue([])
  repo.episodeOccurrences.mockResolvedValue([])
  repo.analysesById.mockResolvedValue([])
  repo.removeOccurrences.mockResolvedValue(new Set())
  repo.staffHandled.mockResolvedValue(new Set())
  repo.moveSources.mockResolvedValue(true)
})
test("ingests explicit identity and actual first source time inside the same transaction", async () => {
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.episodeOccurrence).toHaveBeenCalledWith(
    "1",
    "10",
    JSON.stringify(["BUSINESS", "order-1"]),
    tx,
  )
  expect(repo.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: "1",
      contactId: "2",
      inboxId: "3",
      businessKey: "order-1",
      firstReportedAt: new Date("2026-12-01T01:00:00Z"),
    }),
    tx,
  )
  expect(repo.insertOccurrence).toHaveBeenCalledWith(
    expect.objectContaining({ issueId: "30", refs: ["m1"] }),
    tx,
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "DETECTED",
      operationId: "analysis:20:30",
    }),
    tx,
  )
})
test("reanalysis updates occurrence and audit without duplicating the issue", async () => {
  repo.episodeOccurrence.mockResolvedValue({ id: "40", issueId: "30" })
  repo.get.mockResolvedValue({ id: "30", version: 2, firstResolvedAt: null })
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [{ ...candidate, outcome: "RESOLVED" }] }),
    tx,
  )
  expect(repo.insert).not.toHaveBeenCalled()
  expect(repo.updateOccurrence).toHaveBeenCalledWith(
    "1",
    "40",
    expect.objectContaining({ analysisId: "20", outcome: "RESOLVED" }),
    expect.anything(),
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({ operationId: "analysis:20:30" }),
    expect.anything(),
  )
})
test("new episodes match exact business identity and keep ambiguous identity as proposal", async () => {
  const open = {
    id: "30",
    businessKey: "order-1",
    intent: "delivery",
    state: "OPEN",
    version: 3,
    firstResolvedAt: null,
  }
  repo.matching.mockResolvedValue({ holders: [open], proposal: null })
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.insert).not.toHaveBeenCalled()
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({ version: 4 }),
    expect.anything(),
  )
  repo.insert.mockClear()
  repo.matching.mockResolvedValue({ holders: [], proposal: open })
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [{ ...candidate, businessKey: null }] }),
    tx,
  )
  expect(repo.insert).toHaveBeenCalled()
  expect(repo.insertOccurrence).toHaveBeenLastCalledWith(
    expect.objectContaining({ proposedIssueId: "30" }),
    expect.anything(),
  )
})
test("standalone commitments survive and verified promises cannot be reset by AI", async () => {
  const promise = {
    key: "callback",
    issueKey: null,
    description: "Call tomorrow",
    responsibleParty: null,
    dueAt: null,
    refs: ["m1"],
  }
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [], commitments: [promise] }),
    tx,
  )
  expect(repo.insertCommitment).toHaveBeenCalledWith(
    expect.objectContaining({ issueId: null, state: "PENDING", dueAt: null }),
    expect.anything(),
  )
  repo.insertCommitment.mockClear()
  repo.commitments.mockResolvedValue([
    { candidateKey: "callback", state: "VERIFIED" },
  ])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({
      commitments: [
        { ...promise, issueKey: "delivery", dueAt: "2026-12-03T00:00:00Z" },
      ],
    }),
    tx,
  )
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})
test("aggregation uses latest occurrence of each problem and keeps merged unresolved work open", () => {
  expect(
    aggregateIssueOccurrences([
      occurrence("1", "order-1", "WAITING_BUSINESS"),
      occurrence("3", "order-1", "RESOLVED"),
      occurrence("2", "order-1", "UNRESOLVED"),
    ]).state,
  ).toBe("CLOSED")
  expect(
    aggregateIssueOccurrences([
      occurrence("3", "order-1", "RESOLVED"),
      occurrence("4", "order-2", "WAITING_CUSTOMER"),
    ]).outcome,
  ).toBe("PARTIALLY_RESOLVED")
  expect(aggregateIssueOccurrences([])).toEqual({
    state: "OPEN",
    outcome: "UNKNOWN",
    priority: "NONE",
    resolutionSource: null,
  })
})

const promiseCandidate = {
  key: "call",
  issueKey: null,
  description: "Call",
  responsibleParty: "Agent",
  dueAt: "2026-12-03T00:00:00Z",
  refs: ["m1"],
}
test("updates only pending evidence once without reassigning moved commitments", async () => {
  repo.commitments.mockResolvedValue([
    {
      candidateKey: "call",
      id: "5",
      issueId: "9",
      version: 3,
      state: "PENDING",
      analysisId: "19",
    },
  ])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({
      issues: [],
      commitments: [promiseCandidate, { ...promiseCandidate, key: " CALL " }],
    }),
    tx,
  )
  expect(repo.updateCommitment).toHaveBeenCalledTimes(1)
  const patch = repo.updateCommitment.mock.calls[0]?.[2]
  expect(patch).toMatchObject({
    version: 4,
    analysisId: "20",
    dueAt: new Date(promiseCandidate.dueAt),
    responsibleParty: "Agent",
    refs: ["m1"],
  })
  expect(patch).not.toHaveProperty("issueId")
})
test("accepts a deadline with an offset and stores it in UTC", async () => {
  repo.commitments.mockResolvedValue([])
  const promise = commitmentCandidate.parse({
    ...promiseCandidate,
    dueAt: "2026-12-30T17:00:00+07:00",
  })
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [], commitments: [promise] }),
    tx,
  )
  expect(repo.insertCommitment).toHaveBeenCalledWith(
    expect.objectContaining({ dueAt: new Date("2026-12-30T10:00:00Z") }),
    expect.anything(),
  )
})
test("contradictory normalized keys reject before writes", async () => {
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({
        commitments: [
          promiseCandidate,
          { ...promiseCandidate, key: "CALL", description: "Different" },
        ],
      }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  expect(repo.insert).not.toHaveBeenCalled()
})

test("issue keys normalize before occurrence writes and conflicting identities roll back", async () => {
  const duplicate = { ...candidate, key: " DELIVERY ", businessKey: "order-1" }
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [candidate, duplicate] }),
    tx,
  )
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(1)
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [candidate, { ...duplicate, businessKey: "other" }] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "invalidOutput" } })
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(1)
})
test.each([
  "VERIFIED",
  "CANCELLED",
])("preserves %s and rejects a 501st new commitment", async (state) => {
  repo.commitments.mockResolvedValue([{ candidateKey: "call", state }])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [], commitments: [promiseCandidate] }),
    tx,
  )
  expect(repo.updateCommitment).not.toHaveBeenCalled()
  repo.commitments.mockResolvedValue(
    new Array(500).fill({ candidateKey: "another" }),
  )
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [], commitments: [promiseCandidate] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})
test("a sparse later output preserves previously sourced dates and owners, and an identical revision is skipped", async () => {
  const dueAt = new Date(promiseCandidate.dueAt)
  const item = {
    candidateKey: "call",
    state: "PENDING",
    id: "5",
    version: 3,
    responsibleParty: "Agent",
    dueAt,
    analysisId: "19",
  }
  repo.commitments.mockResolvedValue([item])
  const update = details({
    issues: [],
    commitments: [{ ...promiseCandidate, dueAt: null, responsibleParty: null }],
  })
  await ingestIntelligenceIssues(episode, analysis, update, tx)
  expect(repo.updateCommitment).toHaveBeenCalledWith(
    "1",
    "5",
    expect.objectContaining({ responsibleParty: "Agent", dueAt }),
    tx,
  )
  item.analysisId = analysis.id
  await ingestIntelligenceIssues(episode, analysis, update, tx)
  expect(repo.updateCommitment).toHaveBeenCalledTimes(1)
})

test("replaying the same analysis never updates the occurrence or issues another event", async () => {
  repo.episodeOccurrence.mockResolvedValue({
    issueId: "30",
    analysisId: analysis.id,
  })
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.updateOccurrence).not.toHaveBeenCalled()
  expect(repo.insertOccurrence).not.toHaveBeenCalled()
  expect(repo.event).not.toHaveBeenCalled()
})
test("rejects additions at the episode commitment limit while allowing a replay", async () => {
  const existing = Array.from({ length: 500 }, (_, i) => ({
    candidateKey: String(i),
  }))
  repo.commitments.mockResolvedValue(existing)
  await ingestIntelligenceIssues(episode, analysis, details({ issues: [] }), tx)
  await expect(
    ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues: [], commitments: [promiseCandidate] }),
      tx,
    ),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.insertCommitment).not.toHaveBeenCalled()
})

test("a 501st occurrence aborts ingestion before changing the issue or committing an event", async () => {
  repo.outcomeSources.mockResolvedValue(
    Array.from({ length: 501 }, (_, index) =>
      occurrence(
        String(index),
        JSON.stringify(["BUSINESS", "order-1"]),
        "WAITING_BUSINESS",
      ),
    ),
  )
  await expect(
    ingestIntelligenceIssues(episode, analysis, details(), tx),
  ).rejects.toMatchObject({ data: { reason: "tooManyOccurrences" } })
  expect(repo.update).not.toHaveBeenCalled()
  expect(repo.event).not.toHaveBeenCalled()
})

const manual = {
  manualState: "CLOSED",
  manualOutcome: "RESOLVED",
  manualPriority: null,
  manualOverrideAt: new Date("2026-12-01T02:00:00Z"),
} as const
const noManual = {
  manualState: null,
  manualOutcome: null,
  manualPriority: null,
  manualOverrideAt: null,
}

test("retention restores the surviving source outcome and the first recorded resolution", async () => {
  repo.outcomeSources.mockResolvedValue([
    occurrence("1", "delivery", "WAITING_BUSINESS"),
  ])
  const firstResolvedAt = new Date("2026-12-03")
  repo.firstResolution.mockResolvedValue(firstResolvedAt)
  await restoreRetainedIssue("1", "30", tx)
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    {
      outcome: "WAITING_BUSINESS",
      state: "OPEN",
      priority: "HIGH",
      resolutionSource: null,
      firstResolvedAt,
      version: 2,
    },
    tx,
  )
})

test("retention keeps a stored correction per field, as ingestion does", async () => {
  repo.outcomeSources.mockResolvedValue([
    occurrence("1", "delivery", "RESOLVED", {
      evidenceAt: Date.parse("2026-12-01T01:00:00Z"),
    } as Partial<CustomerIssueOccurrenceModel>),
  ])
  const reopened = {
    id: "30",
    version: 1,
    firstResolvedAt: null,
    manualState: "OPEN",
    manualOutcome: "WAITING_BUSINESS",
    manualPriority: "URGENT",
    manualOverrideAt: new Date("2026-12-04"),
  }
  repo.get.mockResolvedValue(reopened)
  await restoreRetainedIssue("1", "30", tx)
  const restored = repo.update.mock.calls[0]?.[2]
  expect(restored).toMatchObject({
    outcome: "WAITING_BUSINESS",
    state: "OPEN",
    priority: "URGENT",
    resolutionSource: null,
  })
  repo.update.mockClear()
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.update.mock.calls[0]?.[2]).toMatchObject({
    outcome: restored.outcome,
    state: restored.state,
    priority: restored.priority,
  })
})

test("an occurrence the newest analysis of its episode no longer cites is superseded", () => {
  const old = occurrence("1", "a", "UNRESOLVED", { analysisId: "19" })
  const renamed = occurrence("2", "b", "RESOLVED", { analysisId: "20" })
  expect(aggregateIssueOccurrences([old, renamed])).toMatchObject({
    outcome: "RESOLVED",
    state: "CLOSED",
  })
  // An issue the newest analysis did not see keeps its last outcome.
  expect(aggregateIssueOccurrences([old]).outcome).toBe("UNRESOLVED")
})

test("the newest episode decides the outcome of an issue merged across episodes", async () => {
  const merged = [
    occurrence("1", "a", "UNRESOLVED", { episodeId: "9", analysisId: "15" }),
    occurrence("2", "b", "RESOLVED", { episodeId: "10", analysisId: "20" }),
  ]
  expect(aggregateIssueOccurrences(merged)).toMatchObject({
    outcome: "RESOLVED",
    state: "CLOSED",
    priority: "HIGH",
  })
  repo.outcomeSources.mockResolvedValue(merged)
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({
      outcome: "RESOLVED",
      state: "CLOSED",
      // The cited message's send time, not the analysis time.
      firstResolvedAt: new Date("2026-12-01T01:00:00Z"),
    }),
    tx,
  )
})

test("resolution time follows the newest cited message and the audit records the transition", async () => {
  const idleAnalysis = {
    ...analysis,
    analyzedAt: new Date("2026-12-02T01:10:00Z"),
    sources: [
      { createdAt: "2026-12-01T01:00:00Z" },
      { createdAt: "2026-12-01T01:10:00Z" },
    ],
  } as ConversationAnalysisModel
  repo.outcomeSources.mockResolvedValue([
    occurrence("40", "delivery", "RESOLVED"),
  ])
  repo.get.mockResolvedValue({
    id: "30",
    version: 1,
    outcome: "WAITING_BUSINESS",
    firstResolvedAt: null,
  })
  await ingestIntelligenceIssues(
    episode,
    idleAnalysis,
    details({
      issues: [{ ...candidate, outcome: "RESOLVED", refs: ["m1", "m2"] }],
    }),
    tx,
  )
  // Reported at m1, resolved at m2: about 0.17h, not the 24h idle delay.
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({
      firstResolvedAt: new Date("2026-12-01T01:10:00Z"),
    }),
    tx,
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        // A new issue has no earlier outcome.
        outcomeBefore: null,
        outcomeAfter: "RESOLVED",
        resolutionSource: "AI_INFERRED",
      }),
    }),
    tx,
  )
})

test("a reanalysis that keeps a matched issue resolved records no transition", async () => {
  repo.matching.mockResolvedValue({
    holders: [
      { id: "30", businessKey: "order-1", intent: "delivery", state: "CLOSED" },
    ],
    proposal: null,
  })
  repo.get.mockResolvedValue({
    id: "30",
    version: 2,
    outcome: "RESOLVED",
    firstResolvedAt: new Date("2026-11-20"),
  })
  repo.outcomeSources.mockResolvedValue([
    occurrence("40", "delivery", "RESOLVED"),
  ])
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({ issues: [{ ...candidate, outcome: "RESOLVED" }] }),
    tx,
  )
  expect(repo.event).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        outcomeBefore: "RESOLVED",
        outcomeAfter: "RESOLVED",
      }),
    }),
    tx,
  )
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({ firstResolvedAt: new Date("2026-11-20") }),
    tx,
  )
})

test("one order under two intent labels in one response is one issue", async () => {
  await ingestIntelligenceIssues(
    episode,
    analysis,
    details({
      issues: [
        { ...candidate, key: "refund", intent: "Yêu cầu hoàn tiền" },
        {
          ...candidate,
          key: "refund_order",
          intent: "Hoàn tiền đơn hàng",
          outcome: "RESOLVED",
          refs: ["m2"],
        },
      ],
    }),
    tx,
  )
  expect(repo.insertOccurrence).toHaveBeenCalledTimes(1)
  expect(repo.insertOccurrence).toHaveBeenCalledWith(
    expect.objectContaining({
      candidateKey: JSON.stringify(["BUSINESS", "order-1"]),
      outcome: "PARTIALLY_RESOLVED",
      refs: ["m1", "m2"],
    }),
    tx,
  )
})

test("a staff correction survives a reanalysis that cites no newer message", async () => {
  repo.outcomeSources.mockResolvedValue([
    occurrence("40", "delivery", "UNRESOLVED", {
      evidenceAt: Date.parse("2026-12-01T01:00:00Z"),
    } as Partial<CustomerIssueOccurrenceModel>),
  ])
  repo.get.mockResolvedValue({
    id: "30",
    version: 1,
    firstResolvedAt: null,
    ...manual,
  })
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  const update = repo.update.mock.calls[0]?.[2]
  expect(update).toMatchObject({
    outcome: "RESOLVED",
    state: "CLOSED",
    resolutionSource: "HUMAN_CONFIRMED",
  })
  // The correction is still in force, so it is not cleared.
  expect(update).not.toHaveProperty("manualOverrideAt")
})

test("a message sent after the correction lets the analysis decide again and clears it", async () => {
  repo.outcomeSources.mockResolvedValue([
    occurrence("40", "delivery", "UNRESOLVED", {
      evidenceAt: Date.parse("2026-12-01T03:00:00Z"),
    } as Partial<CustomerIssueOccurrenceModel>),
  ])
  repo.get.mockResolvedValue({
    id: "30",
    version: 1,
    firstResolvedAt: null,
    ...manual,
  })
  await ingestIntelligenceIssues(episode, analysis, details(), tx)
  expect(repo.update).toHaveBeenCalledWith(
    "1",
    "30",
    expect.objectContaining({
      outcome: "UNRESOLVED",
      state: "OPEN",
      ...noManual,
    }),
    tx,
  )
})

test("a customer confirmation counts only when the customer writes after a reply", async () => {
  const resolved = { ...candidate, outcome: "RESOLVED" as const }
  // m1 customer request, m2 bot "done", m3 customer "got it, thanks".
  const customer = new Set(["m1", "m3"])
  const confirmedWith = async (
    issues: IntelligenceDetails["issues"],
  ): Promise<unknown> => {
    repo.insertOccurrence.mockClear()
    await ingestIntelligenceIssues(
      episode,
      analysis,
      details({ issues }),
      tx,
      customer,
    )
    return repo.insertOccurrence.mock.calls[0]?.[0]
  }
  expect(
    await confirmedWith([
      { ...resolved, customerConfirmed: true, refs: ["m1", "m2", "m3"] },
    ]),
  ).toEqual(expect.objectContaining({ customerConfirmed: true }))
  // Citing the original request and the bot's "done" is not a confirmation.
  expect(
    await confirmedWith([
      { ...resolved, customerConfirmed: true, refs: ["m1", "m2"] },
    ]),
  ).toEqual(expect.objectContaining({ customerConfirmed: false }))
  // Only a bot message cited.
  expect(
    await confirmedWith([
      { ...resolved, customerConfirmed: true, refs: ["m2"] },
    ]),
  ).toEqual(expect.objectContaining({ customerConfirmed: false }))
  // Each candidate is checked before two candidates of one order merge.
  expect(
    await confirmedWith([
      { ...resolved, customerConfirmed: true, refs: ["m2"] },
      {
        ...resolved,
        title: "Delivery late",
        customerConfirmed: false,
        refs: ["m3"],
      },
    ]),
  ).toEqual(expect.objectContaining({ customerConfirmed: false }))
  expect(
    confirmedByCustomer(
      { customerConfirmed: true, refs: ["m2", "m3"] },
      customer,
    ),
  ).toBe(true)
  expect(
    aggregateIssueOccurrences([
      occurrence("1", "a", "RESOLVED", { customerConfirmed: true }),
    ]).resolutionSource,
  ).toBe("CUSTOMER_CONFIRMED")
  expect(
    aggregateIssueOccurrences([occurrence("1", "a", "RESOLVED")])
      .resolutionSource,
  ).toBe("AI_INFERRED")
  expect(
    aggregateIssueOccurrences([
      occurrence("1", "a", "UNRESOLVED", { customerConfirmed: true }),
    ]).resolutionSource,
  ).toBeNull()
})

test("known findings give the model each issue's key once", async () => {
  repo.knownIssues.mockResolvedValue([
    {
      candidateKey: JSON.stringify(["BUSINESS", "order-1"]),
      outcome: "WAITING_BUSINESS",
      title: "Delivery delayed",
      intent: "delivery",
      businessKey: "order-1",
    },
    {
      candidateKey: JSON.stringify(["BUSINESS", "order-1"]),
      outcome: "UNRESOLVED",
      title: "Delivery delayed",
      intent: "delivery",
      businessKey: "order-1",
    },
    {
      candidateKey: JSON.stringify(["CANDIDATE", "callback"]),
      outcome: "UNKNOWN",
      title: "Callback",
      intent: "callback",
      businessKey: null,
    },
  ])
  repo.commitments.mockResolvedValue([
    { candidateKey: "call", description: "Call back", state: "PENDING" },
  ])
  expect(await knownEpisodeFindings("1", "10", tx)).toEqual({
    issues: [
      {
        key: "order-1",
        title: "Delivery delayed",
        intent: "delivery",
        businessKey: "order-1",
        outcome: "WAITING_BUSINESS",
      },
      {
        key: "callback",
        title: "Callback",
        intent: "callback",
        businessKey: null,
        outcome: "UNKNOWN",
      },
    ],
    commitments: [{ key: "call", description: "Call back", state: "PENDING" }],
  })
})

describe("a reanalysis withdraws what it no longer finds", () => {
  const lateKey = JSON.stringify(["CANDIDATE", "late"])
  // v1 (analysis 19) saw messages 100 and 101; v2 (analysis 20) sees 101 and 102.
  const v1 = { id: "19", sources: [{ id: "100" }, { id: "101" }] }
  const v2 = {
    ...analysis,
    sources: [
      { id: "101", createdAt: "2026-12-01T01:00:00Z" },
      { id: "102", createdAt: "2026-12-01T02:00:00Z" },
    ],
  } as ConversationAnalysisModel
  const withdrawn = (patch: Record<string, unknown> = {}) => ({
    id: "41",
    issueId: "31",
    analysisId: "19",
    candidateKey: lateKey,
    refs: ["m2"],
    reviewVersion: 1,
    ...patch,
  })
  const pending = (patch: Record<string, unknown> = {}) => ({
    id: "60",
    analysisId: "19",
    candidateKey: "call-back",
    refs: ["m2"],
    state: "PENDING",
    ...patch,
  })
  beforeEach(() => {
    repo.knownIssues.mockResolvedValue([{ candidateKey: lateKey }])
    repo.analysesById.mockResolvedValue([v1])
  })

  test("an issue and a promise seen again but not returned are removed and recomputed", async () => {
    repo.episodeOccurrences.mockResolvedValue([withdrawn()])
    repo.commitments.mockResolvedValue([pending()])
    repo.removeOccurrences.mockResolvedValue(new Set(["31"]))
    await ingestIntelligenceIssues(episode, v2, details(), tx)
    expect(repo.removeOccurrences).toHaveBeenCalledWith("1", ["41"], tx)
    expect(repo.removeWithdrawnCommitments).toHaveBeenCalledWith(
      "1",
      ["60"],
      tx,
    )
    // Recomputed from what remains, then dropped if nothing does.
    expect(repo.outcomeSources).toHaveBeenCalledWith("1", "31", tx)
    expect(repo.pruneOrphans).toHaveBeenCalledWith("1", tx)
  })

  test.each([
    ["its cited message scrolled out of the window", { refs: ["m1"] }],
    ["staff reviewed it", { reviewVersion: 2 }],
    ["the model never saw it in the known list", { candidateKey: "other" }],
    ["this analysis wrote it", { analysisId: "20" }],
  ])("an issue is kept when %s", async (_case, patch) => {
    repo.episodeOccurrences.mockResolvedValue([withdrawn(patch)])
    await ingestIntelligenceIssues(episode, v2, details(), tx)
    expect(repo.removeOccurrences).not.toHaveBeenCalled()
    expect(repo.pruneOrphans).not.toHaveBeenCalled()
  })

  test("an issue a person corrected or reopened is kept", async () => {
    repo.episodeOccurrences.mockResolvedValue([withdrawn()])
    repo.staffHandled.mockResolvedValue(new Set(["31"]))
    await ingestIntelligenceIssues(episode, v2, details(), tx)
    expect(repo.staffHandled).toHaveBeenCalledWith("1", ["31"], tx)
    expect(repo.removeOccurrences).not.toHaveBeenCalled()
  })

  describe("the customer gives the order ID after the first analysis", () => {
    const businessKey = JSON.stringify(["BUSINESS", "order-1"])
    const keyed = details({ issues: [{ ...candidate, key: "late" }] })
    const unkeyedIssue = {
      id: "31",
      version: 2,
      businessKey: null,
      firstResolvedAt: null,
    }
    const holder = {
      id: "50",
      version: 4,
      businessKey: "order-1",
      firstResolvedAt: null,
    }
    beforeEach(() => {
      repo.episodeOccurrences.mockResolvedValue([withdrawn()])
      repo.get.mockImplementation(async (_workspace, id) =>
        id === "50" ? holder : unkeyedIssue,
      )
    })

    test("the same issue is updated and takes the key", async () => {
      await ingestIntelligenceIssues(episode, v2, keyed, tx)
      expect(repo.insert).not.toHaveBeenCalled()
      expect(repo.removeOccurrences).not.toHaveBeenCalled()
      expect(repo.update).toHaveBeenCalledWith(
        "1",
        "31",
        { businessKey: "order-1" },
        tx,
      )
      expect(repo.updateOccurrence).toHaveBeenCalledWith(
        "1",
        "41",
        expect.objectContaining({
          analysisId: "20",
          candidateKey: businessKey,
        }),
        tx,
      )
    })

    test("it joins the issue that already holds the order, with its promises", async () => {
      repo.matching.mockResolvedValue({ holders: [holder], proposal: null })
      repo.commitments.mockResolvedValue([
        pending({ issueId: "31", analysisId: "20" }),
        pending({ id: "61", issueId: "77", analysisId: "20" }),
      ])
      await ingestIntelligenceIssues(episode, v2, keyed, tx)
      expect(repo.moveSources).toHaveBeenCalledWith(
        "1",
        "31",
        "50",
        ["41"],
        ["60"],
        tx,
      )
      expect(repo.updateOccurrence).toHaveBeenCalledWith(
        "1",
        "41",
        expect.objectContaining({ reviewVersion: 1 }),
        tx,
      )
      expect(repo.insert).not.toHaveBeenCalled()
      expect(repo.event).toHaveBeenCalledWith(
        expect.objectContaining({ issueId: "50" }),
        tx,
      )
      // The emptied issue is recomputed, then pruned.
      expect(repo.outcomeSources).toHaveBeenCalledWith("1", "31", tx)
      expect(repo.pruneOrphans).toHaveBeenCalledWith("1", tx)
    })

    test("an issue a person handled stays, and never shares the key", async () => {
      repo.matching.mockResolvedValue({ holders: [holder], proposal: null })
      repo.staffHandled.mockResolvedValue(new Set(["31"]))
      await ingestIntelligenceIssues(episode, v2, keyed, tx)
      expect(repo.moveSources).not.toHaveBeenCalled()
      expect(repo.insert).not.toHaveBeenCalled()
      expect(repo.update).not.toHaveBeenCalledWith(
        "1",
        "31",
        { businessKey: "order-1" },
        tx,
      )
    })
  })

  test("a returned issue and a handled promise are kept", async () => {
    repo.episodeOccurrences.mockResolvedValue([
      withdrawn({ candidateKey: JSON.stringify(["BUSINESS", "order-1"]) }),
    ])
    repo.knownIssues.mockResolvedValue([
      { candidateKey: JSON.stringify(["BUSINESS", "order-1"]) },
    ])
    repo.commitments.mockResolvedValue([pending({ state: "FULFILLED" })])
    await ingestIntelligenceIssues(episode, v2, details(), tx)
    expect(repo.removeOccurrences).not.toHaveBeenCalled()
    expect(repo.removeWithdrawnCommitments).not.toHaveBeenCalled()
  })
})
