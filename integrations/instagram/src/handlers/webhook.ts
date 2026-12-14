import type { ContextQueue, HandleRequestProps } from "@chatbotx.io/sdk"
import z from "zod"
import { InstagramWebhookException } from "../exception"
import { logger } from "../lib/logger"
import { hmacSha256Hex, timingSafeStringEqual } from "../lib/webhook"
import {
  INSTAGRAM_MESSAGE_METADATA,
  type InstagramConfig,
  type InstagramPageEntry,
  instagramCommentEventValueSchema,
  instagramWebhookEventSchema,
} from "../schema"

const verifyWebhookSignature = async (
  payload: string,
  signature: string,
  clientSecret: string,
): Promise<boolean> => {
  try {
    const elements = signature.split("=")
    if (elements.length !== 2) {
      return false
    }

    const signatureHash = elements[1]
    const expectedHash = await hmacSha256Hex(clientSecret, payload)

    return timingSafeStringEqual(signatureHash, expectedHash)
  } catch {
    return false
  }
}

/**
 * A Unified Login credential's own (Meta app) secret, then the old Instagram
 * Login app's: channels connected through that old app keep receiving
 * webhooks signed with its secret.
 */
const verifyWithAnySecret = async (
  payload: string,
  signature: string,
  secrets: (string | undefined)[],
): Promise<boolean> => {
  for (const secret of secrets) {
    if (secret && (await verifyWebhookSignature(payload, signature, secret))) {
      return true
    }
  }
  return false
}

/**
 * `live_comments` carries comments on a live broadcast; its value has the same
 * shape as `comments`. Meta asks apps to tell the two apart — a live comment
 * only accepts a private reply, and only while the broadcast runs.
 */
const LIVE_COMMENTS_FIELD = "live_comments"
const INSTAGRAM_COMMENT_FIELDS = new Set(["comments", LIVE_COMMENTS_FIELD])

/**
 * Every comment event on an entry. Instagram Login sends either a top-level
 * `field`/`value` or a `changes` array; every change is taken, not just the
 * first — a busy live broadcast is exactly when Meta batches them.
 */
function collectCommentEvents(
  entry: InstagramPageEntry,
): { value: unknown; isLive: boolean }[] {
  if (entry.field && INSTAGRAM_COMMENT_FIELDS.has(entry.field)) {
    return [{ value: entry.value, isLive: entry.field === LIVE_COMMENTS_FIELD }]
  }
  return (entry.changes ?? [])
    .filter((change) => INSTAGRAM_COMMENT_FIELDS.has(change.field))
    .map((change) => ({
      value: change.value,
      isLive: change.field === LIVE_COMMENTS_FIELD,
    }))
}

const handleWebhookEvent = async (
  req: Request,
  config: InstagramConfig,
  queue: ContextQueue,
): Promise<void> => {
  try {
    const body = await req.text()
    if (!body) {
      throw new InstagramWebhookException("Empty webhook payload")
    }

    const signature = req.headers.get("x-hub-signature-256") ?? ""
    if (!signature) {
      throw new InstagramWebhookException("Missing webhook signature")
    }

    const isValidSignature = await verifyWithAnySecret(body, signature, [
      config.clientSecret,
      config.legacyClientSecret,
    ])

    if (!isValidSignature) {
      throw new InstagramWebhookException("Invalid webhook signature")
    }

    const parsedWebhook = instagramWebhookEventSchema.safeParse(
      JSON.parse(body),
    )
    if (!parsedWebhook.success) {
      logger.warn(
        {
          issues: parsedWebhook.error.issues.map(({ code, path }) => ({
            code,
            path,
          })),
        },
        "instagram webhook payload unrecognized — skipping",
      )
      return
    }
    const webhookData = parsedWebhook.data
    if (webhookData.object !== "instagram") {
      throw new InstagramWebhookException(
        `Unsupported webhook object type: ${webhookData.object}`,
      )
    }

    // Meta batches multiple entries — and multiple messaging events per
    // entry — into a single webhook POST (e.g. a contact sending several DMs
    // quickly). Every entry/event must be processed, not just the first.
    for (const entry of webhookData.entry) {
      const commentEvents = collectCommentEvents(entry)
      if (commentEvents.length > 0) {
        for (const { value: commentValue, isLive } of commentEvents) {
          const parsed =
            instagramCommentEventValueSchema.safeParse(commentValue)
          if (!parsed.success) {
            logger.warn(
              {
                issues: parsed.error.issues.map(({ code, path }) => ({
                  code,
                  path,
                })),
              },
              "comment event parse failed — skipping",
            )
            continue
          }
          const value = parsed.data
          if (!value.media?.id) {
            logger.warn(
              { commentId: value.id },
              "comment webhook missing media.id — skipping",
            )
            continue
          }
          await queue?.add("incomingComment", {
            type: "incomingComment",
            data: {
              integrationType: "instagram",
              integrationIdentifier: entry.id,
              commentData: {
                commentId: value.id,
                postId: value.media.id,
                parentId: value.parent_id,
                fromId: value.from.id,
                fromName: value.from.username ?? value.from.id,
                fromUsername: value.from.username,
                message: value.text,
                createdTime: entry.time,
                ...(isLive ? { isLive: true } : {}),
              },
            },
          })
        }
        continue
      }

      // Handle DM messaging events
      const messaging = entry.messaging
      if (!messaging || messaging.length === 0) {
        continue
      }

      for (const messagingEvent of messaging) {
        // Reshape to a single-entry, single-messaging-event payload so
        // downstream consumers — which only ever read entry[0]/messaging[0] —
        // see exactly the one event this job is for.
        const singleEventPayload = {
          object: webhookData.object,
          entry: [
            { id: entry.id, time: entry.time, messaging: [messagingEvent] },
          ],
        }

        if (messagingEvent.read) {
          await queue?.add("contactMarkAsRead", {
            type: "contactMarkAsRead",
            data: {
              integrationType: "instagram",
              integrationIdentifier: entry.id,
              sourceConversationId: messagingEvent.sender.id,
              payload: singleEventPayload,
            },
          })
          continue
        }

        if (messagingEvent.reaction) {
          await queue?.add("messageReaction", {
            type: "messageReaction",
            data: {
              integrationType: "instagram",
              integrationIdentifier: entry.id,
              messageId: messagingEvent.reaction.mid,
              action: messagingEvent.reaction.action,
              emoji: messagingEvent.reaction.emoji,
              contactSourceId: messagingEvent.sender.id,
            },
          })
          continue
        }

        if (messagingEvent.message?.is_deleted) {
          await queue?.add("deleteIncomingMessage", {
            type: "deleteIncomingMessage",
            data: {
              integrationType: "instagram",
              integrationIdentifier: entry.id,
              messageId: messagingEvent.message.mid,
            },
          })
          continue
        }

        // Skip if this event is not a message, postback, or standalone referral
        if (
          !(
            messagingEvent.message ||
            messagingEvent.postback ||
            messagingEvent.referral
          )
        ) {
          continue
        }

        if (
          messagingEvent.message?.is_echo === true &&
          messagingEvent.message?.metadata === INSTAGRAM_MESSAGE_METADATA
        ) {
          // Skip if this message is from our own bot
          continue
        }

        // Calculate integration identifier
        const integrationIdentifier = messagingEvent.message?.is_echo
          ? messagingEvent.sender.id
          : messagingEvent.recipient.id

        // An echo is a message the account itself sent (inbox, a third-party
        // app); nobody waits on a reply to it, so it takes the low-priority path.
        const jobType =
          messagingEvent.message?.is_echo === true
            ? "incomingMessageEcho"
            : "incomingMessage"
        await queue?.add(jobType, {
          type: jobType,
          data: {
            integrationType: "instagram",
            integrationIdentifier,
            payload: singleEventPayload,
          },
        })
      }
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Unknown error processing webhook"

    throw new InstagramWebhookException(
      `Failed to process webhook event: ${errorMessage}`,
    )
  }
}

const handleSubscriptionEvent = ({
  config,
  req,
}: HandleRequestProps<InstagramConfig>): string => {
  const validation = z.object({
    "hub.mode": z.literal("subscribe"),
    "hub.verify_token": z.literal(config.verifyToken),
    "hub.challenge": z.string().min(1),
  })

  const searchParams = new URL(req.url).searchParams
  const { data } = validation.safeParse(Object.fromEntries(searchParams))

  if (!data) {
    throw new InstagramWebhookException(
      "Invalid webhook verification parameters",
    )
  }

  return data["hub.challenge"]
}

export const webhookHandler = async ({
  config,
  req,
  queue,
}: HandleRequestProps<InstagramConfig>): Promise<string> => {
  try {
    if (req.method === "GET") {
      return handleSubscriptionEvent({ config, req })
    }

    if (req.method === "POST") {
      await handleWebhookEvent(req, config, queue as ContextQueue)

      return "ok"
    }

    throw new InstagramWebhookException(
      `Unsupported HTTP method: ${req.method}`,
    )
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown webhook error"

    throw new InstagramWebhookException(
      `Webhook processing failed: ${errorMessage}`,
    )
  }
}
