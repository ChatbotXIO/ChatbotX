import {
  contactCustomFieldService,
  contactService,
  updateContactFromMessage,
} from "@chatbotx.io/business"
import { extractContactInfo } from "@chatbotx.io/business/extract-contact"
import {
  COMMENT_SAVE_TO_CUSTOM_FIELD_KEYS,
  type CommentAutomationMissReason,
  type CommentOptions,
  type CommentReply,
  type CommentSaveToCustomFields,
} from "@chatbotx.io/database/partials"
import { logger } from "../../../lib/logger"
import { willSendReply } from "./automation-matching"

const NO_REPLY: CommentReply = { type: "none", value: null }

/**
 * The phone facts the reply gates read, each worked out at most once per
 * comment and shared by every automation in the loop.
 *
 * `contactHasPhone` is read once and then kept, on purpose: an automation that
 * saves the comment's number to the contact (`savePhoneToContact`) must not
 * make a later automation in the same run treat the contact as one who
 * "already had" a number — the gate is about the contact BEFORE this comment.
 */
export function createCommentPhoneResolvers(props: {
  workspaceId: string
  contactId: string
  message: string | undefined
  targetCountry: string | null | undefined
}) {
  let commentPhone: string | null | undefined
  let contactPhone: Promise<boolean> | undefined

  const resolveCommentPhone = (): string | null => {
    if (commentPhone === undefined) {
      commentPhone =
        extractContactInfo(props.message, props.targetCountry ?? null, {
          skipEmail: true,
        }).phoneNumber ?? null
    }
    return commentPhone
  }

  const resolveContactHasPhone = (): Promise<boolean> => {
    contactPhone ??= contactService
      .findById({ workspaceId: props.workspaceId, id: props.contactId })
      .then((contact) => Boolean(contact?.phoneNumber?.trim()))
    return contactPhone
  }

  return { resolveCommentPhone, resolveContactHasPhone }
}

export type CommentPhoneResolvers = ReturnType<
  typeof createCommentPhoneResolvers
>

export type GatedReplies = {
  publicReply: CommentReply
  privateReply: CommentReply
  /**
   * Set when a phone option switched off at least one configured branch AND
   * nothing configured is left to send — the miss to record.
   */
  missReason: CommentAutomationMissReason | null
  /** Whether any configured branch was switched off by a phone option. */
  skippedAny: boolean
}

/**
 * Applies the three "already has a phone number" options to the replies an
 * automation (or its matched reply rule) is about to send. Each switch turns
 * off ONE branch; the like, the hide rules and the other branch still run.
 */
export async function applyPhoneReplyGates(
  options: CommentOptions,
  replies: { publicReply: CommentReply; privateReply: CommentReply },
  phone: CommentPhoneResolvers,
): Promise<GatedReplies> {
  const sendsPublic = willSendReply(replies.publicReply)
  const sendsPrivate = willSendReply(replies.privateReply)

  const skipPublicForContact =
    sendsPublic &&
    Boolean(options.skipPublicReplyIfContactHasPhone) &&
    (await phone.resolveContactHasPhone())
  const skipPrivateForComment =
    sendsPrivate &&
    Boolean(options.skipPrivateReplyIfCommentHasPhone) &&
    phone.resolveCommentPhone() !== null
  const skipPrivateForContact =
    sendsPrivate &&
    !skipPrivateForComment &&
    Boolean(options.skipPrivateReplyIfContactHasPhone) &&
    (await phone.resolveContactHasPhone())

  const skipPublic = skipPublicForContact
  const skipPrivate = skipPrivateForComment || skipPrivateForContact
  const skippedAny = skipPublic || skipPrivate
  const nothingLeft =
    skippedAny &&
    !(sendsPublic && !skipPublic) &&
    !(sendsPrivate && !skipPrivate)

  const phoneMissReason = skipPrivateForComment
    ? "commentHasPhoneNumber"
    : "contactHasPhoneNumber"

  return {
    publicReply: skipPublic ? NO_REPLY : replies.publicReply,
    privateReply: skipPrivate ? NO_REPLY : replies.privateReply,
    skippedAny,
    missReason: nothingLeft ? phoneMissReason : null,
  }
}

/** The value each `saveToCustomFields` key takes from this comment, or `null` when it has none. */
function resolveSaveValue(
  key: keyof CommentSaveToCustomFields,
  comment: {
    message: string | undefined
    commentId: string
    postId: string
    phoneNumber: string | null
  },
): string | null {
  switch (key) {
    case "commentText":
      return comment.message?.trim() || null
    case "phoneNumber":
      return comment.phoneNumber
    case "commentId":
      return comment.commentId
    case "postId":
      return comment.postId
    default:
      return null
  }
}

/**
 * Writes what the automation's save options ask for, once it has taken the
 * comment. Never throws: saving is bookkeeping and must not cost the comment
 * its reply.
 *
 * Runs AFTER `applyPhoneReplyGates` for the same automation, so the number this
 * comment brings never blocks the reply to this very comment.
 */
export async function saveCommentToContact(props: {
  options: CommentOptions
  workspaceId: string
  contactId: string
  contactInboxId: string
  automationId: string
  commentId: string
  postId: string
  message: string | undefined
  targetCountry: string | null | undefined
  phone: CommentPhoneResolvers
}): Promise<void> {
  const { options, workspaceId, contactId } = props
  const targets = options.saveToCustomFields
  const fields = targets
    ? COMMENT_SAVE_TO_CUSTOM_FIELD_KEYS.flatMap((key) => {
        const customFieldId = targets[key]
        if (!customFieldId) {
          return []
        }
        const value = resolveSaveValue(key, {
          message: props.message,
          commentId: props.commentId,
          postId: props.postId,
          phoneNumber:
            key === "phoneNumber" ? props.phone.resolveCommentPhone() : null,
        })
        return value === null ? [] : [{ customFieldId, value }]
      })
    : []

  try {
    if (fields.length > 0) {
      await contactCustomFieldService.setValues({
        workspaceId,
        contactId,
        contactInboxId: props.contactInboxId,
        fields,
      })
    }
    if (options.savePhoneToContact && props.phone.resolveCommentPhone()) {
      await updateContactFromMessage({
        workspaceId,
        contactId,
        text: props.message,
        defaultCountry: props.targetCountry ?? null,
      })
    }
  } catch (err) {
    logger.error(
      {
        err,
        workspaceId,
        automationId: props.automationId,
        commentId: props.commentId,
      },
      "Comment automation: failed to save the comment to the contact",
    )
  }
}
