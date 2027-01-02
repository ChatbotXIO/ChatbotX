// @vitest-environment node

import {
  intelligenceDetails,
  intelligenceGenerationOutput,
  issueGroup,
  workspaceMemberPermissionsSchema,
} from "@chatbotx.io/database/partials"
import { expect, test, vi } from "vitest"
import {
  getIntelligence,
  type IntelligenceCaller,
} from "@/features/conversation-intelligence/lib/operations"
import {
  issueListRequest,
  issueListResource,
} from "@/features/conversation-intelligence/schema/issues"
import { intelligenceResource } from "@/features/conversation-intelligence/schema/resource"

const mocks = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock("@chatbotx.io/business", () => ({
  conversationIntelligenceService: { get: mocks.get },
  intelligenceException: vi.fn(),
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueConversationIntelligence: vi.fn(),
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  conversationScopeForCaller: async () => undefined,
}))
vi.mock("@/features/translation/lib/assert-can-manage", () => ({
  canManageTranslation: () => false,
}))

test("completed insights satisfy the response schema without exposing internal source provenance", async () => {
  const source = {
    id: "105",
    createdAt: "2026-12-28T01:00:00.000Z",
    acceptedAt: "2026-12-28T01:00:01.000Z",
    hash: "internal-source-hash",
  }
  const state = {
    enabled: true,
    settingsVersion: 1,
    episode: null,
    stale: false,
    sourceUnavailable: false,
    preview: {
      included: 1,
      characters: 20,
      firstMessageAt: source.createdAt,
      lastMessageAt: source.createdAt,
      charge: "usageBased",
      blockedReason: null,
    },
    analysis: {
      id: "106",
      episodeId: "107",
      sourceRevision: 1,
      settingsVersion: 1,
      versionNo: 1,
      contentLanguage: "en",
      output: {
        title: "Synthetic result",
        summary: "Synthetic summary",
        outcome: "RESOLVED",
        priority: "LOW",
        nextAction: null,
        refs: ["m1"],
        intents: [],
      },
      sources: [source],
      coverage: { eligible: 1, included: 1, omitted: 0, partial: false },
      model: "synthetic-model",
      analyzedAt: new Date("2026-12-28T01:10:00.000Z"),
    },
  }
  mocks.get.mockResolvedValue(state)

  const result = await getIntelligence(
    { workspace: { id: "101" } } as IntelligenceCaller,
    "104",
  )

  expect(() => intelligenceResource.parse(result)).not.toThrow()
  expect(result.analysis?.sources).toEqual([
    { id: source.id, createdAt: source.createdAt },
  ])
  expect(mocks.get).toHaveBeenCalledWith({
    workspaceId: "101",
    conversationId: "104",
    scope: undefined,
  })
  expect(state.analysis.sources[0]).toEqual(source)
  expect(state.analysis.sources[0].hash).toBe("internal-source-hash")
})

test("issue callers can paginate commitments even on an empty issue page", () => {
  const page = { items: [], commitments: [], nextCursor: null }
  expect(issueListResource.parse(page)).toEqual(page)
  const next = issueListResource.parse({ ...page, nextCommitmentsCursor: "12" })
  expect(
    issueListRequest.parse({
      id: "10",
      section: "commitments",
      commitmentsBefore: next.nextCommitmentsCursor,
    }),
  ).toMatchObject({ section: "commitments", commitmentsBefore: "12" })
  expect(
    issueListRequest.safeParse({ id: "10", section: "wrong" }).success,
  ).toBe(false)
})

test("evaluations need criteria v2, a known criterion and a verdict, including not applicable", () => {
  const evaluation = {
    participant: "Bot",
    kind: "bot",
    criteriaVersion: 2,
    criterionKey: "EMPATHY",
    result: "PASS",
    assessment: "Understands the problem",
    refs: ["m1"],
  }
  const details = {
    issues: [],
    commitments: [],
    sentiment: "MIXED",
    findings: [],
    topics: [],
    improvements: [{ suggestion: "Clarify price", refs: ["m1"] }],
    evaluations: [evaluation],
  }
  expect(intelligenceDetails.parse(details)).toEqual(details)
  const generated = intelligenceGenerationOutput.shape.details
  for (const result of [
    "PASS",
    "FAIL",
    "NOT_APPLICABLE",
    "INSUFFICIENT_EVIDENCE",
  ]) {
    expect(
      generated.safeParse({
        ...details,
        evaluations: [{ ...evaluation, result }],
      }).success,
    ).toBe(true)
  }
  for (const invalid of [
    { criteriaVersion: 1 },
    { criterionKey: "NEXT_STEPS" },
    { result: undefined },
  ]) {
    expect(
      generated.safeParse({
        ...details,
        evaluations: [{ ...evaluation, ...invalid }],
      }).success,
    ).toBe(false)
  }
  // Findings carry one of the fixed codes; free text is refused.
  const finding = {
    code: "BOT_LOOP",
    title: "Bot asked for the size three times",
    reason: "Repeated question",
    priority: "MEDIUM",
    status: "OPEN",
    suggestedAction: null,
    refs: ["m1"],
  }
  expect(generated.safeParse({ ...details, findings: [finding] }).success).toBe(
    true,
  )
  expect(
    generated.safeParse({
      ...details,
      findings: [{ ...finding, code: "bot looped" }],
    }).success,
  ).toBe(false)
})
test("manual closure without successful resolution remains distinct in the Inbox", () => {
  expect(issueGroup({ state: "CLOSED", outcome: "UNRESOLVED" })).toBe("CLOSED")
  expect(issueGroup({ state: "OPEN", outcome: "RESOLVED" })).toBe("RESOLVED")
  expect(issueGroup({ state: "OPEN", outcome: "UNKNOWN" })).toBe("OPEN")
  expect(
    issueListRequest.parse({ id: "10", sort: "priority", before: "88" }),
  ).toMatchObject({ sort: "priority", before: "88" })
})

test("member evaluation permission gates assessments and coaching notes together", async () => {
  const details = {
    sentiment: "MIXED",
    issues: [],
    commitments: [],
    topics: [],
    findings: [],
    improvements: [{ suggestion: "Explain the process", refs: ["m1"] }],
    evaluations: [
      {
        participant: "Bot",
        kind: "bot",
        criteriaVersion: 2,
        criterionKey: "EMPATHY",
        result: "PASS",
        assessment: "Listened",
        refs: ["m1"],
      },
    ],
  }
  mocks.get.mockResolvedValue({ analysis: { sources: [], details } })
  const permissions = workspaceMemberPermissionsSchema.parse({
    superAdmin: false,
    analytics: true,
    flows: false,
    contacts: true,
    onlyAssignedContacts: true,
    emailAndPhone: false,
    broadcast: false,
    ecommerce: false,
  })
  const caller = {
    workspace: { id: "101" },
    member: { userId: "4", role: "agent", permissions },
  }
  const hidden = await getIntelligence(caller, "104")
  expect(hidden.analysis?.details?.improvements).toEqual([])
  expect(hidden.analysis?.details?.evaluations).toEqual([])
  expect(hidden.analysis?.details?.sentiment).toBe("MIXED")
  permissions.viewConversationEvaluations = true
  const visible = await getIntelligence(caller, "104")
  expect(visible.analysis?.details).toEqual(details)
})
