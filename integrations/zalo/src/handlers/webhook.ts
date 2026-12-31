import {
  CHANNEL_AUDIENCE_EVENT_JOB_NAME,
  type ChannelAudienceEventJobData,
  type ContextQueue,
  type HandleRequestProps,
  SdkException,
} from "@chatbotx.io/sdk"
import { sha256Hex, timingSafeStringEqual } from "@chatbotx.io/utils/crypto"
import { logger } from "../lib/logger"
import type { ZaloConfig } from "../schema/definition"
import {
  FOLLOW_EVENT_NAMES,
  TAG_EVENT_NAMES,
  ZALO_OA_SEND_EVENT_PREFIX,
  type ZaloWebhookEvent,
  zaloWebhookEventSchema,
} from "../schema/webhook"

const TAG_EVENT_NAME_SET = new Set<string>(TAG_EVENT_NAMES)
const FOLLOW_EVENT_NAME_SET = new Set<string>(FOLLOW_EVENT_NAMES)

/** Zalo sends `timestamp` as epoch milliseconds in a string; null when unreadable. */
const parseZaloTimestamp = (timestamp: string | undefined): number | null => {
  const millis = Number(timestamp)
  return Number.isFinite(millis) && millis > 0 ? millis : null
}

/**
 * A `follow`/`unfollow` event carries `oa_id` + `follower.id` and no
 * sender/recipient, so it never fits the message path. Returns the audience
 * job payload, or null when the event is not a well-formed (un)follow. A QR
 * scan that makes the user follow arrives as an ordinary `follow` (with a
 * `source` hint), so it scores the same way.
 */
export const parseZaloFollowEvent = (
  webhookData: ZaloWebhookEvent,
): ChannelAudienceEventJobData | null => {
  const isFollow = webhookData.event_name === "follow"
  if (!(isFollow || webhookData.event_name === "unfollow")) {
    return null
  }
  const followerId = webhookData.follower?.id
  if (!(webhookData.oa_id && followerId)) {
    return null
  }
  return {
    integrationType: "zalo",
    integrationIdentifier: webhookData.oa_id,
    event: {
      kind: isFollow ? "follow" : "unfollow",
      user: { sourceId: followerId },
      occurredAt: new Date(
        parseZaloTimestamp(webhookData.timestamp) ?? Date.now(),
      ).toISOString(),
      ...(webhookData.source ? { source: webhookData.source } : {}),
    },
  }
}

type SignatureFailure = "missingSecret" | "missingSignature" | "mismatch"

const SIGNATURE_HEADER_PATTERN = /^mac=([0-9a-f]{64})$/

/**
 * Checks `X-ZEvent-Signature: mac=sha256(appId + rawBody + timestamp + OA
 * Secret Key)`; `config.verifyToken` holds that key. The body must be the text
 * as received: re-serializing the parsed JSON changes it and never matches.
 * Returns why the signature is not valid, or null when it is.
 */
const findSignatureFailure = async ({
  rawBody,
  webhookData,
  signature,
  config,
}: {
  rawBody: string
  webhookData: ZaloWebhookEvent
  signature: string | null
  config: ZaloConfig
}): Promise<SignatureFailure | null> => {
  if (!config.verifyToken) {
    return "missingSecret"
  }
  const receivedHash = signature?.match(SIGNATURE_HEADER_PATTERN)?.[1]
  if (!receivedHash) {
    return "missingSignature"
  }
  const expectedHash = await sha256Hex(
    `${webhookData.app_id}${rawBody}${webhookData.timestamp}${config.verifyToken}`,
  )
  return timingSafeStringEqual(receivedHash, expectedHash) ? null : "mismatch"
}

/**
 * Zalo delivers a failed event again, unchanged, for up to about two hours, so
 * the limit leaves ample room for that. It is half of the 24 hours the message
 * upsert looks back for a known id, which leaves the other half for a queue
 * backlog.
 */
const MAX_EVENT_AGE_MS = 12 * 60 * 60 * 1000

/** Without a readable `timestamp` the age is unknown and the event is kept. */
const isEventTooOld = (timestamp: string | undefined): boolean => {
  const sentAt = parseZaloTimestamp(timestamp)
  return sentAt !== null && Date.now() - sentAt > MAX_EVENT_AGE_MS
}

const handleWebhookEvent = async (
  req: Request,
  config: ZaloConfig,
  queue: ContextQueue,
): Promise<void> => {
  try {
    const rawBody = await req.text()
    const body = rawBody ? JSON.parse(rawBody) : null
    if (!body) {
      throw new SdkException("Empty webhook payload")
    }

    const webhookData = zaloWebhookEventSchema.parse(body)

    if (webhookData.app_id !== config.clientId) {
      throw new SdkException("Invalid app_id in webhook payload")
    }

    const signatureFailure = await findSignatureFailure({
      rawBody,
      webhookData,
      signature: req.headers.get("X-ZEvent-Signature"),
      config,
    })
    const isFollowEvent = FOLLOW_EVENT_NAME_SET.has(webhookData.event_name)
    if (signatureFailure) {
      // Deliberate, do not make this stricter: an event is dropped only once a
      // real delivery proved the stored OA Secret Key. A wrong key can be saved,
      // and Zalo never resends an acked event, so enforcing earlier would lose
      // customers' messages (docs/zalo-oa-webhook.md, "Why not earlier").
      // (Un)follow awards leaderboard points, so it always needs a signature.
      // The stored state decides, not the cached `isProven`, which can lag.
      const isDropped =
        isFollowEvent ||
        (await config.webhookSecretProof?.isCurrentlyProven()) === true
      logger.warn(
        {
          appId: webhookData.app_id,
          eventName: webhookData.event_name,
          reason: signatureFailure,
          isDropped,
        },
        "Zalo webhook signature is not valid",
      )
      if (isDropped) {
        // Acked: Zalo needs a 200, also for its test event when the webhook URL
        // is saved, before the admin can see the OA Secret Key.
        return
      }
    } else {
      // Only a signed timestamp can be trusted, so only signed events are judged.
      // Before `markProven`: an old event says nothing about the key in use now.
      if (isEventTooOld(webhookData.timestamp)) {
        logger.warn(
          {
            appId: webhookData.app_id,
            eventName: webhookData.event_name,
            timestamp: webhookData.timestamp,
          },
          "Zalo webhook event is too old",
        )
        return
      }
      if (config.webhookSecretProof?.isProven === false) {
        await config.webhookSecretProof.markProven()
      }
    }

    // Tag events carry oa_id + tag (no sender/recipient). Route them before
    // the message-event handling below.
    if (TAG_EVENT_NAME_SET.has(webhookData.event_name) && webhookData.oa_id) {
      await queue.add("channelLabelChange", {
        type: "channelLabelChange",
        data: {
          integrationType: "zalo",
          integrationIdentifier: webhookData.oa_id,
          payload: webhookData,
        },
      })
      return
    }

    const followEvent = parseZaloFollowEvent(webhookData)
    if (followEvent) {
      await queue.add(CHANNEL_AUDIENCE_EVENT_JOB_NAME, {
        type: CHANNEL_AUDIENCE_EVENT_JOB_NAME,
        data: followEvent,
      })
      return
    }
    if (isFollowEvent) {
      // Malformed (un)follow without oa_id/follower: ack and drop rather
      // than fall into the message path and throw "Missing sender".
      return
    }

    // Message events always carry sender/recipient.
    if (!(webhookData.sender && webhookData.recipient)) {
      throw new SdkException("Missing sender/recipient in message event")
    }

    // Delivery receipts carry only the delivered msg_id — no text or
    // attachments — so routing them to incomingMessage makes the handler
    // throw "No content found" and the job retry forever. There is no
    // delivered-status pipeline yet; ack and drop.
    if (webhookData.event_name === "user_received_message") {
      return
    }

    if (webhookData.event_name === "user_seen_message") {
      await queue.add("contactMarkAsRead", {
        type: "contactMarkAsRead",
        data: {
          integrationType: "zalo",
          integrationIdentifier: webhookData.recipient.id,
          sourceConversationId: webhookData.sender.id,
          payload: webhookData,
        },
      })
      return
    }

    // Some events carry sender/recipient but no `message` (e.g.
    // `user_submit_info`, or an event name Zalo adds later). The channel
    // parser returns null for them and the worker throws "Unable to parse
    // received message" on every retry, so ack and drop them here instead.
    if (!webhookData.message) {
      logger.info(
        { eventName: webhookData.event_name },
        "Dropping Zalo webhook event without a message",
      )
      return
    }

    const integrationIdentifier = webhookData.event_name.includes("user_send")
      ? webhookData.recipient.id
      : webhookData.sender.id

    // `oa_send_*` is the OA's own send echoed back (also sends made through the
    // API); nobody waits on a reply to it, so it takes the low-priority path.
    const jobType = webhookData.event_name.startsWith(ZALO_OA_SEND_EVENT_PREFIX)
      ? "incomingMessageEcho"
      : "incomingMessage"
    await queue.add(jobType, {
      type: jobType,
      data: {
        integrationType: "zalo",
        integrationIdentifier,
        payload: webhookData,
      },
    })
  } catch (error) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Unknown error processing webhook"

    throw new SdkException(`Failed to process webhook event: ${errorMessage}`)
  }
}

export const webhookHandler = async ({
  config,
  req,
  queue,
}: HandleRequestProps<ZaloConfig>): Promise<string> => {
  try {
    if (req.method === "POST") {
      await handleWebhookEvent(req, config, queue as ContextQueue)

      return "ok"
    }

    throw new SdkException(`Unsupported HTTP method: ${req.method}`)
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown webhook error"

    throw new SdkException(`Webhook processing failed: ${errorMessage}`)
  }
}
