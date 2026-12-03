import type {
  ConversationStep,
  ConversationTurn,
} from "@chatbotx.io/integration-meta-business-agent"
import { distributedStore } from "@chatbotx.io/redis"
import { notFoundException, validationException } from "../errors"
import { logger } from "../logger"
import type { STEP_KINDS, STEP_STATUSES } from "./constants"
import {
  callMeta,
  type MetaBusinessAgentRequest,
  requireTarget,
} from "./runtime"
import { SECONDS_TO_MS, truncateDiagnostic } from "./schema"

/** Test conversation ids ChatbotX issued per inbox: a sorted set scored by issue time. */
const TEST_CONVERSATION_TTL_SECONDS = 24 * 60 * 60
const TEST_CONVERSATION_CAP = 200
const MAX_SCORE = Number.MAX_SAFE_INTEGER

const DEFAULT_STEPS_LIMIT = 25
const MAX_STEPS_LIMIT = 100

const testConversationsKey = (inboxId: string) =>
  `meta-business-agent:test-conversations:${inboxId}`

/**
 * Remembers a conversation id Meta issued to a test chat of this inbox: kept 24
 * hours, at most 200 (the oldest are dropped). Only these ids may be read back as
 * steps, so the steps endpoint cannot be pointed at a real customer's number. A
 * failure is logged only: the reply was already produced.
 */
export const recordTestConversation = async (
  inboxId: string,
  conversationId: string,
): Promise<void> => {
  const key = testConversationsKey(inboxId)
  try {
    await distributedStore.zadd(key, Date.now(), conversationId)
    await distributedStore.expire(key, TEST_CONVERSATION_TTL_SECONDS)
    const members = await distributedStore.zrangebyscore(key, 0, MAX_SCORE)
    for (const stale of members.slice(
      0,
      Math.max(0, members.length - TEST_CONVERSATION_CAP),
    )) {
      await distributedStore.zrem(key, stale)
    }
  } catch (err) {
    logger.warn(
      { err, inboxId },
      "Could not record a Meta Business Agent test conversation",
    )
  }
}

const isIssuedTestConversation = async (
  inboxId: string,
  conversationId: string,
): Promise<boolean> =>
  (
    await distributedStore.zrangebyscore(
      testConversationsKey(inboxId),
      Date.now() - TEST_CONVERSATION_TTL_SECONDS * SECONDS_TO_MS,
      MAX_SCORE,
    )
  ).includes(conversationId)

export type StepKind = (typeof STEP_KINDS)[number]
const KIND_BY_META: Record<ConversationStep["type"], StepKind> = {
  LLM_CALL: "model",
  TOOL_CALL: "tool",
}

export type StepStatus = (typeof STEP_STATUSES)[number]
type MetaStepStatus = NonNullable<ConversationStep["status"]>
const STATUS_BY_META: Record<MetaStepStatus, StepStatus> = {
  SUCCESS: "success",
  ERROR: "error",
  TIMEOUT: "timeout",
}

export type TestStep = {
  kind: StepKind
  status: StepStatus | null
  latencyMs: number | null
  modelOutputPreview: string | null
  toolName: string | null
  toolInput: string | null
  toolOutput: string | null
  /** True when a text field was cut at 64 KB. */
  truncated: boolean
}

export type TestTurn = {
  turnId: string
  /** When the turn started; Meta sends milliseconds here (and seconds on a test reply). */
  timestamp: Date | null
  latencyMs: number | null
  steps: TestStep[]
}

export type TestSteps = {
  turns: TestTurn[]
  /** Set while there may be more: a short or empty page does not mean the end. */
  nextCursor: string | null
}

export type ListTestStepsInput = {
  conversationId: string
  cursor?: string
  limit?: number
}

const toStep = (meta: ConversationStep): TestStep => {
  const preview = truncateDiagnostic(meta.llm_output_preview)
  const toolInput = truncateDiagnostic(meta.tool_input)
  const toolOutput = truncateDiagnostic(meta.tool_output)
  return {
    kind: KIND_BY_META[meta.type],
    status: meta.status ? STATUS_BY_META[meta.status] : null,
    latencyMs: meta.latency_ms ?? null,
    modelOutputPreview: preview.text,
    toolName: meta.tool_name ?? null,
    toolInput: toolInput.text,
    toolOutput: toolOutput.text,
    truncated: preview.truncated || toolInput.truncated || toolOutput.truncated,
  }
}

const toTurn = (meta: ConversationTurn): TestTurn => ({
  turnId: meta.turn_id,
  timestamp:
    meta.timestamp === null || meta.timestamp === undefined
      ? null
      : new Date(meta.timestamp),
  latencyMs: meta.e2e_latency_ms ?? null,
  steps: meta.steps.map(toStep),
})

/**
 * The model and tool steps behind a test chat, for a conversation id ChatbotX
 * issued for this inbox; any other id is "not found". Never cached: steps can
 * hold customer data and tool output.
 */
const listTestSteps = async (
  request: MetaBusinessAgentRequest,
  input: ListTestStepsInput,
): Promise<TestSteps> => {
  const limit = input.limit ?? DEFAULT_STEPS_LIMIT
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= MAX_STEPS_LIMIT)) {
    throw validationException(
      "limit",
      `Use a number from 1 to ${MAX_STEPS_LIMIT}`,
    )
  }
  const target = await requireTarget(request)
  if (
    !(await isIssuedTestConversation(request.inboxId, input.conversationId))
  ) {
    throw notFoundException("Test conversation not found")
  }
  return await callMeta("read", async () => {
    const page = await request.gateway.listConversationTurns(target, {
      user_phone_number: input.conversationId,
      limit,
      ...(input.cursor ? { after: input.cursor } : {}),
    })
    return {
      turns: page.data.map(toTurn),
      nextCursor: page.paging?.next
        ? (page.paging.cursors?.after ?? null)
        : null,
    }
  })
}

/** Why the AI answered the way it did in a test chat. */
export const metaBusinessAgentTestStepOperations = { listTestSteps }
