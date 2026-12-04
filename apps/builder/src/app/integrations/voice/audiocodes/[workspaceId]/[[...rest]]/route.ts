import {
  conversationService,
  resolveWorkspaceFreezeReasonById,
  voiceAudioCodesEndpointService,
  voiceIntegrationService,
} from "@chatbotx.io/business"
import {
  type AudioCodesActivityIn,
  endAudioCodesCall,
  handleAudioCodesActivities,
  resolveAudioCodesInbox,
} from "@chatbotx.io/integration-voice"
import { voiceAudioCodesLink } from "@chatbotx.io/redis"
import { integrationQueue } from "@chatbotx.io/worker-config"
import type { NextRequest } from "next/server"
import { audiocodesConversationUrls } from "@/features/integration-voice/lib/audiocodes-urls"
import { voiceWebhookBaseUrlForConnect } from "@/features/integration-voice/lib/webhook-base-url"
import { logger } from "@/lib/log"

const POSITIVE_INTEGER = /^[1-9]\d{0,18}$/
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n
/** LiveHub conversation ids are UUIDs; the id lands in URLs and Redis keys. */
const CONVERSATION_ID = /^[A-Za-z0-9._-]{1,128}$/
const BEARER = /^Bearer\s+(\S+)$/i
const EXPIRES_SECONDS = 120

type Params = { params: Promise<{ workspaceId: string; rest?: string[] }> }

const json = (body: unknown, status = 200) => Response.json(body, { status })
const notFound = () => json({}, 404)

const isWorkspaceId = (value: string): boolean =>
  POSITIVE_INTEGER.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX

const CONVERSATION_ACTIONS = ["activities", "refresh", "disconnect"] as const
type ConversationAction = (typeof CONVERSATION_ACTIONS)[number]

const isAction = (value: string | undefined): value is ConversationAction =>
  CONVERSATION_ACTIONS.includes(value as ConversationAction)

/** LiveHub's "save" probe: no auth, no DB read. */
export const GET = async (_req: NextRequest, { params }: Params) => {
  const { workspaceId, rest } = await params
  if (!isWorkspaceId(workspaceId) || (rest && rest.length > 0)) {
    return notFound()
  }
  return json({ type: "ac-bot-api", success: true })
}

/**
 * AudioCodes LiveHub Bot API for one workspace: create a conversation, then
 * `activities`, `refresh` and `disconnect`. Every POST carries
 * `Authorization: Bearer <workspace voice token>`. The state machine lives in
 * `@chatbotx.io/integration-voice` (`handleAudioCodesActivities`).
 */
export const POST = async (req: NextRequest, { params }: Params) => {
  const { workspaceId, rest = [] } = await params
  if (!isWorkspaceId(workspaceId)) {
    return notFound()
  }

  try {
    const token = BEARER.exec(req.headers.get("authorization") ?? "")?.[1]
    const record = token
      ? await voiceAudioCodesEndpointService.verify({ workspaceId, token })
      : null
    if (!record) {
      return json({}, 401)
    }
    const { tokenHash } = record

    if (rest.length === 0) {
      return await createConversation(req, workspaceId, tokenHash)
    }

    const [segment, conversationId, action, ...extra] = rest
    if (
      segment !== "conversations" ||
      !(conversationId && CONVERSATION_ID.test(conversationId)) ||
      !isAction(action) ||
      extra.length > 0
    ) {
      return notFound()
    }
    const stored = await voiceAudioCodesLink.getConversation(conversationId)
    if (!stored || stored.workspaceId !== workspaceId) {
      return notFound()
    }

    if (action === "refresh") {
      // LiveHub refreshes about every 90 s: extend the record's TTL so calls
      // longer than an hour keep their link.
      await voiceAudioCodesLink.openConversation(conversationId, stored)
      return json({ expiresSeconds: EXPIRES_SECONDS })
    }
    if (action === "disconnect") {
      await endAudioCodesCall({ conversationId, queue: integrationQueue })
      return json({})
    }
    return await handleActivities(req, workspaceId, conversationId)
  } catch (err: unknown) {
    logger.error({ err, workspaceId }, "AudioCodes bot api request failed")
    return json({}, 500)
  }
}

async function createConversation(
  req: NextRequest,
  workspaceId: string,
  tokenHash: string,
) {
  const { freezeReason } = await resolveWorkspaceFreezeReasonById(workspaceId)
  if (freezeReason) {
    return json({}, 403)
  }
  const body = (await req.json().catch(() => null)) as {
    conversation?: unknown
  } | null
  const conversationId = body?.conversation
  if (
    typeof conversationId !== "string" ||
    !CONVERSATION_ID.test(conversationId)
  ) {
    return json({}, 400)
  }
  // The record key is global: never let one workspace overwrite another's.
  const existing = await voiceAudioCodesLink.getConversation(conversationId)
  if (existing && existing.workspaceId !== workspaceId) {
    return json({}, 409)
  }
  await voiceAudioCodesLink.openConversation(conversationId, {
    workspaceId,
    tokenHash,
  })
  return json({
    ...audiocodesConversationUrls(
      voiceWebhookBaseUrlForConnect(),
      workspaceId,
      conversationId,
    ),
    expiresSeconds: EXPIRES_SECONDS,
  })
}

async function handleActivities(
  req: NextRequest,
  workspaceId: string,
  conversationId: string,
) {
  const [body, { freezeReason }] = await Promise.all([
    req.json().catch(() => null) as Promise<{
      activities?: AudioCodesActivityIn[]
    } | null>,
    resolveWorkspaceFreezeReasonById(workspaceId),
  ])
  await handleAudioCodesActivities({
    workspaceId,
    conversationId,
    activities: Array.isArray(body?.activities) ? body.activities : [],
    queue: integrationQueue,
    now: Date.now(),
    frozen: Boolean(freezeReason),
    resolveInbox: async (callee) =>
      resolveAudioCodesInbox(
        await voiceIntegrationService.listByWorkspace({ workspaceId }),
        callee,
      ),
    loadPendingChallenge: (id) =>
      conversationService.hasPendingStepChallenge({
        conversationId: id,
        workspaceId,
      }),
  })
  return json({})
}
