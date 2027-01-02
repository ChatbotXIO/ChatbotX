import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import {
  intelligenceOutcome,
  intelligenceOutput,
  intelligencePriority,
} from "./conversation-intelligence"

export const customerIssueState = z.enum(["OPEN", "CLOSED"])
export const intelligenceSentiment = z.enum([
  "POSITIVE",
  "NEUTRAL",
  "NEGATIVE",
  "MIXED",
  "UNKNOWN",
])
// Manual closure and successful resolution are independent in historical records.
export function issueGroup(issue: {
  state: z.infer<typeof customerIssueState>
  outcome: z.infer<typeof intelligenceOutcome>
}) {
  return issue.outcome === "RESOLVED" ? "RESOLVED" : issue.state
}

/** Who confirmed the current RESOLVED outcome. */
export const issueResolutionSource = z.enum([
  "AI_INFERRED",
  "CUSTOMER_CONFIRMED",
  "HUMAN_CONFIRMED",
])
export type IssueResolutionSource = z.infer<typeof issueResolutionSource>

export const customerCommitmentState = z.enum([
  "PENDING",
  "VERIFIED",
  "CANCELLED",
])
export const customerIssueEventType = z.enum([
  "DETECTED",
  "CORRECT",
  "REOPEN",
  "MERGE",
  "SPLIT",
  "MOVE",
  "REVIEW",
  "VERIFY",
  "REOPEN_COMMITMENT",
])
const references = z
  .array(z.string().regex(/^m[1-9][0-9]*$/))
  .min(1)
  .max(20)
export const issueCandidate = z.strictObject({
  key: z.string().min(1).max(120),
  businessKey: z.string().max(200).nullable(),
  intent: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  outcome: intelligenceOutcome,
  priority: intelligencePriority,
  customerConfirmed: z.boolean(),
  refs: references,
})
export const commitmentCandidate = z.strictObject({
  key: z.string().min(1).max(120),
  issueKey: z.string().max(120).nullable(),
  description: z.string().min(1).max(2000),
  responsibleParty: z.string().max(120).nullable(),
  dueAt: z.iso.datetime({ offset: true }).nullable(),
  refs: references,
})
/** Fixed finding codes. */
export const findingCode = z.enum([
  "UNRESOLVED_REQUEST",
  "UNANSWERED_QUESTION",
  "PREMATURE_CLOSURE",
  "MISSED_COMMITMENT",
  "HANDOFF_NEEDED",
  "POSSIBLE_INCORRECT_INFORMATION",
  "BOT_LOOP",
  "CUSTOMER_COMPLAINT",
  "SALES_OPPORTUNITY",
  "URGENT_RISK",
  "OTHER",
])
export type FindingCode = z.infer<typeof findingCode>
/** Codes that explain why a conversation went wrong: the "Root causes" section. */
export const rootCauseCodes = [
  "UNRESOLVED_REQUEST",
  "UNANSWERED_QUESTION",
  "PREMATURE_CLOSURE",
  "MISSED_COMMITMENT",
  "HANDOFF_NEEDED",
  "POSSIBLE_INCORRECT_INFORMATION",
  "BOT_LOOP",
] as const satisfies readonly FindingCode[]
export function isRootCause(code: FindingCode) {
  return (rootCauseCodes as readonly FindingCode[]).includes(code)
}
/** Evaluation criteria v2, one per criterion. PASS always means met. */
export const evaluationCriterion = z.enum([
  "ANSWER",
  "ACCURACY",
  "RESOLUTION",
  "PROFESSIONALISM",
  "EMPATHY",
  "CLOSING",
  "HANDOFF",
  "COMMITMENTS",
  "NO_REPETITION",
  "TOOL_USE",
])
export type EvaluationCriterion = z.infer<typeof evaluationCriterion>
export const evaluationResult = z.enum([
  "PASS",
  "FAIL",
  "NOT_APPLICABLE",
  "INSUFFICIENT_EVIDENCE",
])
const finding = z.strictObject({
  code: findingCode,
  title: z.string().trim().min(1).max(200),
  reason: z.string().max(2000),
  priority: intelligencePriority,
  status: z.enum(["OPEN", "ACKNOWLEDGED", "CLOSED"]),
  suggestedAction: z.string().max(2000).nullable(),
  refs: references,
})
const evaluation = z.strictObject({
  participant: z.string().max(120),
  kind: z.enum(["bot", "human"]),
  criteriaVersion: z.literal(2),
  criterionKey: evaluationCriterion,
  result: evaluationResult,
  assessment: z.string().max(2000),
  refs: references,
})
const improvements = z
  .array(
    z.strictObject({
      suggestion: z.string().trim().min(1).max(1000),
      refs: references,
    }),
  )
  .max(20)

// Generation requires every property for strict structured-output providers.
const generatedDetails = z.strictObject({
  issues: z.array(issueCandidate).max(20),
  commitments: z.array(commitmentCandidate).max(20),
  sentiment: intelligenceSentiment,
  topics: z.array(z.string().max(120)).max(20),
  findings: z.array(finding).max(30),
  evaluations: z.array(evaluation).max(30),
  improvements,
})
export const intelligenceDetails = generatedDetails
export type IntelligenceDetails = z.infer<typeof intelligenceDetails>
export type IssueCandidate = z.infer<typeof issueCandidate>
const id = zodBigintAsString()
export const issueCommand = z.strictObject({
  operationId: z
    .string()
    .uuid()
    .describe(
      "Client-generated UUID, reused only when retrying the identical command",
    ),
  command: z
    .enum([
      "CORRECT",
      "REOPEN",
      "MERGE",
      "SPLIT",
      "MOVE",
      "REVIEW",
      "VERIFY",
      "REOPEN_COMMITMENT",
    ])
    .describe(
      "Issue command to perform; VERIFY requires evidence and canVerify permission; REOPEN_COMMITMENT returns a verified commitment to pending and requires canVerify",
    ),
  issueId: id
    .nullable()
    .describe(
      "Issue id from listIssues; null for standalone commitment verification",
    ),
  expectedVersion: z
    .number()
    .int()
    .positive()
    .describe(
      "Current issue or commitment version from getIssue or listIssues",
    ),
  targetId: id
    .nullable()
    .describe("Target issue id from listIssues; required for merge and move"),
  targetVersion: z
    .number()
    .int()
    .positive()
    .nullable()
    .describe("Current target issue version from getIssue"),
  occurrenceIds: z
    .array(id)
    .max(100)
    .describe("Occurrence ids from getIssue to split or move"),
  commitmentIds: z
    .array(id)
    .max(100)
    .describe("Commitment ids from getIssue to move with selected occurrences"),
  commitmentId: id
    .nullable()
    .describe(
      "Commitment id from getIssue or listIssues for VERIFY or REOPEN_COMMITMENT",
    ),
  reviewId: id
    .nullable()
    .describe("Occurrence id from getIssue with a proposed match"),
  acceptMatch: z
    .boolean()
    .nullable()
    .describe("Accept or reject the proposed issue match for REVIEW"),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .nullable()
    .describe("Replacement title for correction or new split issue"),
  state: customerIssueState
    .nullable()
    .describe("Replacement issue open or closed state"),
  outcome: intelligenceOutcome.nullable().describe("Replacement issue outcome"),
  priority: intelligencePriority
    .nullable()
    .describe("Replacement attention priority"),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe("Required human-readable audit reason"),
  evidence: z
    .object({ analysisId: id, referenceId: z.string().regex(/^m[1-9][0-9]*$/) })
    .nullable()
    .describe(
      "Analysis id and reference id from getEvidence proving fulfillment",
    ),
})
export type IssueCommand = z.infer<typeof issueCommand>

export const intelligenceGenerationOutput = intelligenceOutput.extend({
  details: generatedDetails,
})
