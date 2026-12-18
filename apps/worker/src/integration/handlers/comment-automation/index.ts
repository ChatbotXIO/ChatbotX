import { commentAutomationAnalyticsService } from "@chatbotx.io/analytics"
import {
  commentAutomationService,
  commentLikeFence,
  contactInboxService,
  contactService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  type CommentAutomationMissReason,
  type CommentReply,
  commentAutomationChannelSupportsImageFilter,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import { createMessageRepository } from "@chatbotx.io/database/repositories"
import type {
  CommentAutomationMissInsert,
  CommentAutomationModel,
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger"
import { createId } from "@chatbotx.io/utils"
import {
  ChatJobAction,
  chatQueue,
  type IntegrationJobProcessCommentAutomation,
} from "@chatbotx.io/worker-config"
import { logger } from "../../../lib/logger"
import { integrationService } from "../../../services/integrations"
import {
  computeDelayMs,
  isCommentReply,
  isExclusivePostTarget,
  MATCH_EVERY_COMMENT,
  matchKeywords,
  matchMentionCount,
  matchPost,
  matchPostHashtags,
  matchReplyRule,
  needsMentionCount,
  selectAutomationsToRun,
  sortByPostTargetPriority,
  willSendReply,
  withLiveCapabilityLimits,
} from "./automation-matching"
import {
  type CommentAutomationChannelType,
  supportsCommentLike,
} from "./channel-type"
import { createAttachmentInfoResolver } from "./comment-attachment"
import {
  type CommentTagInfo,
  countMentions,
  createCommentTagResolvers,
} from "./comment-tags"
import { enqueueDeferredPrivateReply } from "./deferred-private-reply"
import { applyHideRules, moderateCommentWithAI } from "./moderation"
import { createPostCaptionResolver, type PostCaption } from "./post-caption"
import {
  executePrivateReply,
  isCommentFlaggedHighIntent,
  isOutsidePrivateReplyWindow,
  privateReplyRequiresHighIntent,
  privateReplyWindowLabel,
  supportsPrivateReply,
} from "./private-reply"
import {
  isPrivateReplyQuotaReached,
  PRIVATE_REPLY_QUOTA_REACHED_ERROR,
} from "./private-reply-quota"
import { executePublicReply } from "./public-reply"
import {
  logAutomationSkipped,
  logUnsupportedCapability,
  recordAndDispatchReply,
  recordBlockedPrivateReply,
  recordConfiguredBranchFailures,
  recordReplyFailure,
} from "./record"
import { withReplayPriority } from "./replay-priority"
import {
  applyPhoneReplyGates,
  createCommentPhoneResolvers,
  saveCommentToContact,
} from "./reply-gates"
import type { CommentReplyOutcome } from "./reply-outcome"

export { isCommentReply } from "./automation-matching"

/**
 * Everything `processCommentAutomation` needs before it can look at a single
 * automation. Extracted so the caller can wrap exactly this phase in one
 * try/catch — a failure here belongs to the whole comment, not to any one
 * automation, and so cannot be recorded as an analytics event.
 */
async function loadCommentAutomationContext(props: {
  integrationType: string
  integrationIdentifier: string
  channelType: CommentAutomationChannelType
  contactInboxId: string
  workspaceId: string
}) {
  const { integrationRow } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      props.integrationType as IntegrationType,
      props.integrationIdentifier,
    )

  const contactInbox = await contactInboxService.findBy({
    where: { id: props.contactInboxId },
  })

  // Scoped by the account the comment arrived on: an automation tied to
  // another Page/account of the same channel must neither answer nor record a
  // miss for it.
  const automations = await commentAutomationService.findActiveAutomations({
    workspaceId: props.workspaceId,
    channelType: props.channelType,
    inboxId: integrationRow.inboxId,
  })

  const workspace = await workspaceService.findById({ id: props.workspaceId })

  return {
    integrationRow,
    auth: integrationRow.auth as MessengerAuthValue,
    contactInbox,
    automations,
    workspace,
  }
}

export async function processCommentAutomation(
  data: IntegrationJobProcessCommentAutomation["data"],
): Promise<void> {
  const {
    integrationType,
    integrationIdentifier,
    workspaceId,
    conversationId,
    contactInboxId,
    commentId,
    postId,
    channelPostId,
    parentId,
    fromId: _fromId,
    message,
    tags,
    createdTime,
    isLive = false,
    onlyAutomationId,
    continueAfterDecline,
    startAfterAutomationId,
  } = data

  // When the customer commented, not when this job runs — `replyAfter` can put
  // minutes between the two, and every analytics panel buckets on the comment.
  const occurredAt = new Date(createdTime * 1000)

  const channelType = integrationType as CommentAutomationChannelType

  // Everything up to the automation loop runs before any automation is known,
  // so a throw here cannot be attributed to one and cannot become an event row.
  // It is re-thrown to BullMQ untouched — but logged with the comment's identity
  // first, because the worker's own `failed` handler only has a job id, which is
  // not enough to tell which Page, post or workspace lost a reply.
  //
  // An `IntegrationNotFoundError` from the lookup below needs nothing extra
  // here: this channel-originated job passes through
  // `runIntegrationJobWithWebhookContext` in `integration/job-context.ts`,
  // which completes the job after throttled orphaned-integration cleanup.
  let context: Awaited<ReturnType<typeof loadCommentAutomationContext>>
  try {
    context = await loadCommentAutomationContext({
      integrationType,
      integrationIdentifier,
      channelType,
      contactInboxId,
      workspaceId,
    })
  } catch (err) {
    logger.error(
      {
        err,
        workspaceId,
        commentId,
        postId,
        conversationId,
        integrationType,
        integrationIdentifier,
      },
      "Comment automation failed before any automation ran",
    )
    throw err
  }

  const { integrationRow, auth, contactInbox, workspace } = context

  // A replayed missed comment runs its one automation only. Filtered before the
  // loop, so every other automation neither replies nor records a miss for it.
  //
  // Run order is specific-post automations, then hashtag ones, then all-post
  // ones — see `exclusiveHandlerId` in the loop below.
  const automations = selectAutomationsToRun(
    sortByPostTargetPriority(context.automations),
    { onlyAutomationId, startAfterAutomationId },
  ).map((automation) => withLiveCapabilityLimits(automation, channelType))

  if (onlyAutomationId && automations.length === 0) {
    logger.info(
      { automationId: onlyAutomationId, workspaceId, commentId },
      "Missed comment replay skipped: automation no longer active",
    )
    return
  }
  if (startAfterAutomationId && automations.length === 0) {
    logger.info(
      { automationId: startAfterAutomationId, workspaceId, commentId },
      "Comment automation: no automation ranked after the declined one",
    )
    return
  }

  if (!contactInbox) {
    logger.warn(
      { contactInboxId, workspaceId, commentId },
      "Comment automation skipped: contactInbox not found",
    )
    return
  }

  const phone = createCommentPhoneResolvers({
    workspaceId,
    contactId: contactInbox.contactId,
    message,
    targetCountry: workspace.targetCountry,
  })

  const resolveAttachmentInfo = createAttachmentInfoResolver({
    channelType,
    workspaceId,
    commentId,
    integrationRow,
    auth,
  })

  const { resolveMentions, resolveTagInfo } = createCommentTagResolvers({
    channelType,
    workspaceId,
    inboxId: integrationRow.inboxId,
    commentId,
    message,
    tags,
    integrationRow,
    auth,
  })

  // The post's caption, read at most once per comment and only when an
  // automation targets hashtags.
  const loadPostCaption = createPostCaptionResolver({
    channelType,
    workspaceId,
    postId,
    integrationRow,
  })

  // The incoming comment's own message row, looked up at most once per run —
  // tag tracking reads it before the loop, and every automation hangs its
  // like/hide/parent threading off it inside.
  const messageRepo = await createMessageRepository()
  let commentMessage: MessageModel | null | undefined
  const loadCommentMessage = async (): Promise<MessageModel | null> => {
    if (commentMessage === undefined) {
      commentMessage =
        (await messageRepo.findBySourceId(
          commentId,
          conversationId,
          workspaceId,
          occurredAt,
        )) ?? null
    }
    return commentMessage
  }

  // Tag tracking is counted ONCE per comment, not once per automation: the
  // counters are lifetime totals on the contact, so two automations with the
  // option on must not add the same comment twice. Only comments that pass an
  // automation's post/reply/keyword filters are counted (see
  // `tracksTagsForComment`), but it runs ahead of the per-user dedup on
  // purpose. Awaited before any reply dispatches so `{{total_tagged}}` renders
  // the total that includes this comment.
  if (
    await anyAutomationTracksTags(automations, workspace.timezone, {
      postId,
      commentId,
      parentId,
      message,
      isLive,
      loadPostCaption,
    })
  ) {
    await trackCommentTags({
      workspaceId,
      commentId,
      postId,
      contactId: contactInbox.contactId,
      messageRepo,
      loadCommentMessage,
      resolveTagInfo,
    })
  }

  // Meta allows a single comment_id-anchored DM per comment, and that budget is
  // shared by every automation matching this one comment — so it is tracked
  // across the loop, not per automation. A replay runs long after the webhook's
  // own run, so that budget may already be spent by another automation — and
  // so may a run resumed after AI moderation.
  let privateReplyClaimed =
    onlyAutomationId || startAfterAutomationId
      ? await commentAutomationService.hasSentPrivateReply({
          workspaceId,
          channelType,
          commentId,
        })
      : false

  // Read at most once per comment, and only once an automation actually has a
  // private reply to send — see `isPrivateReplyQuotaReached`.
  let privateReplyQuotaReached: boolean | undefined
  const resolvePrivateReplyQuotaReached = async (): Promise<boolean> => {
    privateReplyQuotaReached ??= await isPrivateReplyQuotaReached(workspaceId)
    return privateReplyQuotaReached
  }

  // Every automation that declines this comment, flushed in ONE insert after
  // the loop. `findActiveAutomations` scopes by workspace + channel + account,
  // not by post, so a single comment is shown to every active automation of
  // that account (plus the unscoped ones) — writing a row per decline inside
  // the loop would fire one statement per automation per comment on a busy
  // Page.
  const misses: CommentAutomationMissInsert[] = []
  const collectMiss = (
    automationId: string,
    reason: CommentAutomationMissReason,
  ) => {
    misses.push({
      id: createId(),
      workspaceId,
      automationId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      postId,
      commentId,
      commentText: message ?? null,
      reason,
      occurredAt,
    })
  }

  // The first specific-post / hashtag automation that takes this comment —
  // passes every filter, hands it to AI moderation, or declines it only because
  // it already answered this person on this post — is the only one that runs:
  // every automation after it is left alone, neither answering nor recording a
  // miss. An all-post automation never stops the ones after it.
  let exclusiveHandlerId: string | null = null
  const takeComment = (automation: CommentAutomationModel) => {
    if (isExclusivePostTarget(automation.post)) {
      exclusiveHandlerId = automation.id
    }
  }

  for (const automation of automations) {
    if (exclusiveHandlerId) {
      logger.info(
        {
          handledByAutomationId: exclusiveHandlerId,
          skippedAutomationIds: automations
            .slice(automations.indexOf(automation))
            .map((skipped) => skipped.id),
          commentId,
          postId,
          workspaceId,
        },
        "Comment automation: comment taken by a specific-post or hashtag automation, later automations not run",
      )
      break
    }
    // Set once this run holds the automation's "once per user per post" row,
    // so a run that ends up sending nothing can hand it back.
    let dedupClaimed = false
    let anythingDispatched = false
    // Set when a phone option switched a configured reply branch off.
    let skippedByPhone = false
    let phoneMissReason: CommentAutomationMissReason | null = null
    // The replies this run sends: the matched reply rule's or the default
    // pair, after the phone options. Set once every filter passed.
    let replies: {
      publicReply: CommentReply
      privateReply: CommentReply
    } = {
      publicReply: automation.publicReply,
      privateReply: automation.privateReply,
    }
    try {
      if (
        !commentAutomationService.isWithinSchedule(
          automation,
          workspace.timezone,
        )
      ) {
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: "outside schedule",
        })
        collectMiss(automation.id, "outsideSchedule")
        continue
      }
      if (!matchPost(automation.post, postId, isLive)) {
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: "post does not match",
        })
        collectMiss(automation.id, "postNotMatched")
        continue
      }
      const hashtagMatch = await matchPostHashtags(
        automation.post,
        loadPostCaption,
      )
      if (hashtagMatch !== "matched") {
        const captionUnavailable = hashtagMatch === "captionUnavailable"
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: captionUnavailable
            ? "post caption unavailable for the hashtag filter"
            : "post has none of the target hashtags",
        })
        collectMiss(
          automation.id,
          captionUnavailable
            ? "postCaptionUnavailable"
            : "postHashtagNotMatched",
        )
        continue
      }

      // Before the reply filters on purpose: an abusive comment must be
      // checked whether or not this automation would have answered it, and a
      // comment the AI moderates is never answered. The hide rules keep their
      // old place below — after the filters, hiding AND answering.
      const moderation = await moderateCommentWithAI({
        automation,
        channelType,
        data,
        contactInbox,
        loadCommentMessage,
      })
      if (moderation === "pendingAI") {
        // The AI job re-runs this automation alone, so it holds the comment
        // now: a lower-priority automation must not answer it meanwhile. If
        // the resumed run declines it, the rest run then (`continueAfterDecline`).
        takeComment(automation)
        // Not a miss yet: the AI job records one if it moderates the comment,
        // or re-runs this automation past moderation if it does not.
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: "waiting for AI moderation",
        })
        continue
      }
      if (
        automation.options.ignoreCommentReplies &&
        isCommentReply(parentId, postId, commentId)
      ) {
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          // The one skip whose cause is invisible without the raw id: Facebook
          // varies the composite form of `parent_id` per post type, and a
          // wrongly-classified top-level comment looks identical in the log to
          // a genuine reply.
          parentId,
          reason: "comment is a reply",
        })
        collectMiss(automation.id, "commentIsReply")
        continue
      }
      // Reply rules come first: the first one whose condition the comment
      // meets answers it with its own replies, and the default `includeKeywords`
      // filter is not checked. Exclude keywords still apply to every rule.
      const matchedRule = await matchReplyRule(automation.replyRules, {
        message,
        resolveCommentPhone: phone.resolveCommentPhone,
        resolveMentionCount: async () => countMentions(await resolveMentions()),
      })
      if (
        !matchKeywords(
          matchedRule ? MATCH_EVERY_COMMENT : automation.includeKeywords,
          automation.excludeKeywords,
          message,
          automation.excludeKeywordsType,
        )
      ) {
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: matchedRule
            ? "comment has an excluded keyword"
            : "keywords do not match",
        })
        collectMiss(automation.id, "keywordsNotMatched")
        continue
      }
      if (matchedRule) {
        logger.info(
          {
            automationId: automation.id,
            replyRuleId: matchedRule.id,
            conditionType: matchedRule.condition.type,
            commentId,
            workspaceId,
          },
          "Comment automation: reply rule matched",
        )
      }
      if (!matchedRule && needsMentionCount(automation.includeKeywords)) {
        const mentionCount = countMentions(await resolveMentions())
        if (!matchMentionCount(automation.includeKeywords, mentionCount)) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: `comment tagged ${mentionCount} accounts, expected at least ${automation.includeKeywords.mentionCount ?? 1}`,
          })
          collectMiss(automation.id, "mentionCountNotMatched")
          continue
        }
      }

      // After the text gates on purpose: this one may cost a Graph call, which
      // `resolveAttachmentInfo` makes at most once per comment and shares with
      // the hide rules below.
      if (automation.options.onlyCommentsWithImage) {
        if (!commentAutomationChannelSupportsImageFilter(channelType)) {
          // Skipping here would make the automation answer no one, so the
          // switch is ignored rather than enforced.
          logUnsupportedCapability({
            automationId: automation.id,
            commentId,
            capability: "image filter unsupported",
          })
        } else if (!(await resolveAttachmentInfo()).hasImage) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: "comment has no image attachment",
          })
          collectMiss(automation.id, "noImageAttachment")
          continue
        }
      }

      if (automation.options.replyToNewContactsOnly) {
        const priorCount =
          await commentAutomationService.getPriorContactInboxCount({
            contactId: contactInbox.contactId,
          })
        if (priorCount > 1) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: "contact is not new",
          })
          collectMiss(automation.id, "contactNotNew")
          continue
        }
      }

      if (automation.options.replyOncePerUserPerPost) {
        const existing = await commentAutomationService.findDedup({
          automationId: automation.id,
          contactId: contactInbox.contactId,
          postId,
        })
        if (existing) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: "already replied to this user on this post",
          })
          collectMiss(automation.id, "alreadyRepliedOnPost")
          // Already answered this person on this post: it still holds the
          // comment, so a lower-priority automation must not answer instead
          // (and a re-run of this job cannot slip past it either).
          takeComment(automation)
          continue
        }
      }

      if (!automation.options.replyToUsersWhoCommentedOnOtherPosts) {
        const repliedElsewhere =
          await commentAutomationService.hasRepliedOnOtherPost({
            automationId: automation.id,
            contactId: contactInbox.contactId,
            postId,
          })
        if (repliedElsewhere) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: "user already engaged on another post",
          })
          collectMiss(automation.id, "engagedOnOtherPost")
          continue
        }
      }

      // The phone options turn off one reply branch each — after every
      // filter, so a comment they touch is still liked and hidden like any
      // other this automation takes.
      const gated = await applyPhoneReplyGates(
        automation.options,
        {
          publicReply: matchedRule?.publicReply ?? automation.publicReply,
          privateReply: matchedRule?.privateReply ?? automation.privateReply,
        },
        phone,
      )
      replies = {
        publicReply: gated.publicReply,
        privateReply: gated.privateReply,
      }
      skippedByPhone = gated.skippedAny
      phoneMissReason = gated.missReason
      if (gated.skippedAny) {
        logAutomationSkipped({
          automationId: automation.id,
          commentId,
          postId,
          workspaceId,
          reason: gated.missReason
            ? `every reply switched off by a phone option (${gated.missReason})`
            : "one reply branch switched off by a phone option",
        })
      }

      // The read above is only a fast path that keeps the miss reason
      // accurate; THIS insert is what actually enforces "once per user per
      // post". Two comments from one person milliseconds apart both pass the
      // read, and only one of them can win the row.
      if (automation.options.replyOncePerUserPerPost) {
        dedupClaimed = await commentAutomationService.claimDedup({
          automationId: automation.id,
          contactId: contactInbox.contactId,
          postId,
          workspaceId,
        })
        if (!dedupClaimed) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason:
              "already replied to this user on this post (concurrent comment)",
          })
          collectMiss(automation.id, "alreadyRepliedOnPost")
          // Already answered this person on this post: it still holds the
          // comment, so a lower-priority automation must not answer instead
          // (and a re-run of this job cannot slip past it either).
          takeComment(automation)
          continue
        }
      }

      // Every filter passed: from here on this automation has taken the
      // comment, even if a send below fails.
      takeComment(automation)

      if (
        automation.options.saveToCustomFields ||
        automation.options.savePhoneToContact
      ) {
        // Not awaited: saving must not hold up the reply, and never throws.
        saveCommentToContact({
          options: automation.options,
          workspaceId,
          contactId: contactInbox.contactId,
          contactInboxId: contactInbox.id,
          automationId: automation.id,
          commentId,
          postId,
          message,
          targetCountry: workspace.targetCountry,
          phone,
        })
      }

      const delay = computeDelayMs(automation.replyAfter)

      const dbMessage = await loadCommentMessage()

      let parentMessageId: string | null = null
      let parentMessageCreatedAt: Date | null = null

      if (dbMessage) {
        parentMessageId = dbMessage.id
        parentMessageCreatedAt = dbMessage.createdAt
        const conversationRef = {
          id: conversationId,
          workspaceId,
        } as ConversationModel
        const messageRef = { id: dbMessage.id, createdAt: dbMessage.createdAt }

        if (automation.options.likeUserComment) {
          if (supportsCommentLike(channelType)) {
            const likeOptions = withReplayPriority()
            const likeSeq = await commentLikeFence.next({
              commentId: dbMessage.id,
              workspaceId,
            })
            chatQueue
              .add(
                ChatJobAction.changeChannelMessageState,
                {
                  type: ChatJobAction.changeChannelMessageState,
                  data: {
                    conversation: conversationRef,
                    contactInbox,
                    message: messageRef,
                    liked: true,
                    likeSeq,
                    fromCommentAutomation: true,
                  },
                },
                ...(likeOptions ? [likeOptions] : []),
              )
              .catch((err: unknown) =>
                logger.error(
                  { err, automationId: automation.id, commentId },
                  "Failed to like comment",
                ),
              )
          } else {
            logUnsupportedCapability({
              automationId: automation.id,
              commentId,
              capability: "like comment unsupported",
            })
          }
        }

        await applyHideRules({
          automation,
          channelType,
          data,
          contactInbox,
          occurredAt,
          loadCommentMessage,
          resolveAttachmentInfo,
        })
      } else {
        // Liking, hiding and parent threading all hang off the incoming
        // comment's message row. Losing it degrades all three without touching
        // the reply — which used to happen with no trace at all.
        logger.warn(
          {
            automationId: automation.id,
            commentId,
            conversationId,
            workspaceId,
          },
          "Comment automation: incoming comment message row not found, skipping like/hide and parent threading",
        )
      }

      // Built once here and threaded into every async reply job, so a job that
      // gives up without delivering anything can roll the row back — see
      // `commentAutomationService.deleteDedup`.
      const dedup = {
        automationId: automation.id,
        contactId: contactInbox.contactId,
        postId,
        workspaceId,
      }

      let publicOutcome: CommentReplyOutcome | null = null
      let privateOutcome: CommentReplyOutcome | null = null
      // A DM handed to the deferred job rather than sent here. Counts as
      // dispatched for the dedup row below — the comment's single private reply
      // is already spoken for — but not for the replies counter, which only
      // moves once something actually went out.
      let privateDeferred = false

      try {
        publicOutcome = await executePublicReply(replies.publicReply, {
          auth,
          automationId: automation.id,
          integrationType,
          integrationIdentifier,
          commentId,
          channelType,
          conversationId,
          contactInboxId,
          delay,
          workspaceId,
          contactInbox,
          message,
          parentMessageId,
          parentMessageCreatedAt,
          dedup,
        })
      } catch (err) {
        logger.error(
          { err, automationId: automation.id, commentId },
          "Failed to send public reply",
        )
        await recordReplyFailure({
          workspaceId,
          automationId: automation.id,
          contactInbox,
          commentId,
          postId,
          message,
          occurredAt,
          channelType,
          replyChannel: "public",
          replyType: replies.publicReply.type,
          error: err,
        })
      }

      // Outside the try on purpose: recording is bookkeeping, and a throw here
      // must not be caught as a dispatch failure and logged a second time.
      if (publicOutcome) {
        await recordAndDispatchReply({
          workspaceId,
          automationId: automation.id,
          contactInbox,
          commentId,
          postId,
          message,
          occurredAt,
          replyChannel: "public",
          outcome: publicOutcome,
        })
      }

      // A private reply the channel cannot carry can never be delivered — same
      // class as the like/hide capability checks above: logged, not recorded as
      // a failed delivery, since nothing was attempted.
      //
      // Two shapes of that. Threads has no private-reply API at all. And a
      // `flow` cannot run over a conditional channel's DM: TikTok grants exactly
      // one comment-anchored message while `sendFlowStep` needs a
      // `conversation_id` from step 2 onwards, so `executePrivateReply` rejects
      // it outright. The second is checked HERE as well as in the executor
      // because the defer branch below runs first — deferring a flow would claim
      // the comment's single DM budget, blocking another automation's
      // deliverable `text` DM, and then record nothing when the executor
      // declined it minutes later. Only a legacy row reaches it: new writes
      // normalize `flow` away on these channels.
      const privateReplyUnsupported =
        willSendReply(replies.privateReply) &&
        (!supportsPrivateReply(channelType) ||
          (replies.privateReply.type === "flow" &&
            privateReplyRequiresHighIntent(channelType)))

      if (privateReplyUnsupported) {
        logUnsupportedCapability({
          automationId: automation.id,
          commentId,
          capability: "private reply unsupported",
        })
      } else {
        // Two ways a configured DM never leaves, both decided here rather than
        // inside the executor so they can be recorded. Neither is a *filtered*
        // comment — this one passed every filter — it is a delivery Meta will not
        // accept, which is exactly what the automation "attempted", so it earns a
        // `failed` row the Error Logs panel can explain. No `logProviderError`:
        // Meta was never called, so no third party failed.
        const privateReplyBlockedReason = resolvePrivateReplyBlockedReason({
          privateReply: replies.privateReply,
          privateReplyClaimed,
          botMessageQuotaReached:
            willSendReply(replies.privateReply) &&
            (await resolvePrivateReplyQuotaReached()),
          channelType,
          createdTime,
          delay,
          isLive,
        })

        // On a conditional channel (TikTok) the DM is only permitted once the
        // channel has flagged the comment high intent, and that verdict rides
        // a separate webhook with no ordering guarantee. If the flag is not on
        // the comment row yet, hand the branch to the deferred job rather than
        // calling the executor: it re-checks on a bounded schedule and either
        // sends or records one blocked event.
        //
        // The comment's single DM is claimed here, not when the deferred job
        // eventually sends — otherwise a second automation matching the same
        // comment would queue a second deferral for the same budget.
        const deferPrivateReply =
          !privateReplyBlockedReason &&
          willSendReply(replies.privateReply) &&
          privateReplyRequiresHighIntent(channelType) &&
          !isCommentFlaggedHighIntent(dbMessage?.contentAttributes)

        if (deferPrivateReply) {
          privateReplyClaimed = true
          privateDeferred = true
          await enqueueDeferredPrivateReply({
            integrationType,
            integrationIdentifier,
            workspaceId,
            automationId: automation.id,
            channelType,
            commentId,
            postId,
            channelPostId,
            conversationId,
            contactInboxId,
            message,
            createdTime,
            occurredAtIso: occurredAt.toISOString(),
            privateReply: replies.privateReply,
            dedup,
            // Carried so the deferred job can spend whatever is left of it,
            // rather than dropping `replyAfter` the moment a DM is deferred.
            delay,
            attempt: 0,
          })
        } else if (privateReplyBlockedReason) {
          logAutomationSkipped({
            automationId: automation.id,
            commentId,
            postId,
            workspaceId,
            reason: privateReplyBlockedReason.logReason,
          })
          await recordBlockedPrivateReply({
            workspaceId,
            automationId: automation.id,
            contactInbox,
            commentId,
            postId,
            message,
            occurredAt,
            replyChannel: "private",
            replyType: replies.privateReply.type,
            errorDetail: privateReplyBlockedReason.errorDetail,
          })
        } else {
          try {
            privateOutcome = await executePrivateReply(replies.privateReply, {
              auth,
              automationId: automation.id,
              integrationType,
              integrationIdentifier,
              commentId,
              channelType,
              conversationId,
              channelPostId,
              contactInboxId,
              contactInbox,
              workspaceId,
              delay,
              message,
              createdTime,
              isLive,
              dedup,
            })
            privateReplyClaimed ||= privateOutcome !== null
          } catch (err) {
            logger.error(
              { err, automationId: automation.id, commentId },
              "Failed to send private reply",
            )
            await recordReplyFailure({
              workspaceId,
              automationId: automation.id,
              contactInbox,
              commentId,
              postId,
              message,
              occurredAt,
              channelType,
              replyChannel: "private",
              replyType: replies.privateReply.type,
              error: err,
            })
          }
        }
      }

      if (privateOutcome) {
        await recordAndDispatchReply({
          workspaceId,
          automationId: automation.id,
          contactInbox,
          commentId,
          postId,
          message,
          occurredAt,
          replyChannel: "private",
          outcome: privateOutcome,
        })
      }

      // Dedup/count fire once dispatch is *enqueued*, not once an async reply
      // (flow, AIAgent) actually succeeds. Three rules, all deliberate:
      //
      // 1. One branch failing must NOT hold back the row when the other one
      //    dispatched — skipping it there let the contact's next comment post
      //    the successful branch a second time. A missed DM beats a duplicate.
      // 2. An automation that sends nothing (like/hide only, or a private
      //    reply the channel cannot deliver at all — see
      //    `privateReplyUnsupported` above) still gets a row, so
      //    `replyOncePerUserPerPost` keeps gating it once per user per post.
      // 3. An async job that later gives up rolls the row back itself via
      //    `deleteDedup` (see `dedup` above), so the contact is not blocked
      //    forever. `sendFlow` is the exception: a flow can fail at any step
      //    long after dispatch, and rolling back there would reopen the
      //    duplicate-reply hole.
      // 4. A deferred DM counts as dispatched: the comment's single private
      //    reply is already claimed, and without the row the contact's next
      //    comment would match again and queue a second deferral.
      anythingDispatched =
        publicOutcome !== null || privateOutcome !== null || privateDeferred
      const anythingConfigured =
        willSendReply(replies.publicReply) ||
        willSendReply(replies.privateReply)

      // 5. A branch the phone options switched off is not "nothing
      //    configured": with nothing else sent, the contact must stay
      //    answerable — the next comment may carry no phone number.
      if (!anythingDispatched && skippedByPhone) {
        if (dedupClaimed) {
          await commentAutomationService.deleteDedup(dedup)
        }
        if (phoneMissReason) {
          collectMiss(automation.id, phoneMissReason)
        }
      } else if (anythingDispatched || !anythingConfigured) {
        if (!dedupClaimed) {
          await commentAutomationService.insertDedup(dedup)
        }
      } else if (dedupClaimed) {
        // Claimed up front but nothing went out: give the slot back, exactly
        // as the old insert-after-dispatch never wrote one.
        await commentAutomationService.deleteDedup(dedup)
      }

      if (privateOutcome?.recordInInbox) {
        try {
          await privateOutcome.recordInInbox()
        } catch (err) {
          logger.warn(
            { err, automationId: automation.id, commentId },
            "Failed to record the private reply in the inbox",
          )
        }
      }

      // Replies has the same scope as the delivery columns beside it, and that
      // scope is per CHANNEL, not per automation: where a comment-anchored DM
      // exists it counts DMs, so a Messenger automation replying publicly only
      // reads zero across the whole row rather than showing a reply count with
      // no delivery stats under it. Where the channel has no DM at all
      // (Threads) the public reply is the only reply there is, and counting
      // nothing left every column of a working automation at zero.
      //
      // TikTok has a DM, so it counts DMs — but only ones that actually went
      // out. A deferred branch deliberately does NOT count here; the deferred
      // job increments this itself if and when it sends.
      // Mirrors `countsTowardStats` in the analytics service — the two decide
      // the same question for the same row and must agree.
      // `anythingDispatched` above stays as it is: dedup guards against sending
      // twice and has nothing to do with stats.
      const replyCounts = supportsPrivateReply(channelType)
        ? privateOutcome !== null
        : publicOutcome !== null
      if (replyCounts) {
        await commentAutomationService.incrementRepliesCount(automation.id)
      }
    } catch (err) {
      logger.error(
        { err, automationId: automation.id, commentId, workspaceId },
        "Failed to process comment automation",
      )
      if (dedupClaimed && !anythingDispatched) {
        await commentAutomationService
          .deleteDedup({
            automationId: automation.id,
            contactId: contactInbox.contactId,
            postId,
          })
          .catch((releaseErr: unknown) =>
            logger.warn(
              { err: releaseErr, automationId: automation.id, commentId },
              "Failed to release the reply-once slot after a failed run",
            ),
          )
      }
      await recordConfiguredBranchFailures({
        workspaceId,
        automationId: automation.id,
        contactInbox,
        commentId,
        postId,
        message,
        occurredAt,
        publicReply: replies.publicReply,
        privateReply: replies.privateReply,
        error: err,
      })
    }
  }

  // One insert for every automation that passed on this comment. Outside the
  // loop and outside its try/catch on purpose: a decline is bookkeeping, and
  // `recordMisses` never throws, so this can neither fail a reply nor be
  // skipped because some other automation in the list blew up.
  await commentAutomationAnalyticsService.recordMisses(misses)

  // The run AI moderation resumed for one specific-post / hashtag automation,
  // which then declined the comment: the original run stopped at it while it
  // waited, so the automations ranked after it get their turn now.
  const resumedAutomation = automations[0]
  if (
    continueAfterDecline &&
    onlyAutomationId &&
    resumedAutomation &&
    isExclusivePostTarget(resumedAutomation.post) &&
    !exclusiveHandlerId
  ) {
    await processCommentAutomation({
      ...data,
      onlyAutomationId: undefined,
      moderationChecked: undefined,
      continueAfterDecline: undefined,
      startAfterAutomationId: onlyAutomationId,
    })
  }
}

/**
 * Why a configured private reply will not be dispatched at all, or `null` when
 * it can go ahead.
 *
 * Both reasons are the channel's rules, not ours: a comment-anchored DM is
 * accepted only inside the channel's window (7 days on Meta, 48 hours on
 * TikTok), and only once per comment no matter how many automations match it.
 */
export function resolvePrivateReplyBlockedReason(props: {
  privateReply: CommentReply
  privateReplyClaimed: boolean
  /** See `isPrivateReplyQuotaReached`: an inline DM bypasses the chat gate. */
  botMessageQuotaReached: boolean
  channelType: CommentAutomationChannelType
  createdTime: number
  delay: number
  isLive?: boolean
}): { logReason: string; errorDetail: string } | null {
  if (!willSendReply(props.privateReply)) {
    return null
  }

  if (props.privateReplyClaimed) {
    return {
      logReason: "private reply already claimed for this comment",
      errorDetail:
        "Private reply not sent: another automation already used this comment's single private reply",
    }
  }

  if (
    isOutsidePrivateReplyWindow({
      channelType: props.channelType,
      createdTime: props.createdTime,
      delay: props.delay,
      isLive: props.isLive,
    })
  ) {
    const window = privateReplyWindowLabel(props.channelType, props.isLive)
    return {
      logReason: `comment older than ${window}`,
      errorDetail: `Private reply not sent: the comment is outside ${window}`,
    }
  }

  if (props.botMessageQuotaReached) {
    return {
      logReason: "bot message quota reached",
      errorDetail: PRIVATE_REPLY_QUOTA_REACHED_ERROR,
    }
  }

  return null
}

type TagTrackingComment = {
  postId: string
  commentId: string
  parentId: string | undefined
  message: string | undefined
  isLive: boolean
  loadPostCaption: () => Promise<PostCaption>
}

/**
 * Whether this automation wants the comment's tags counted: the same schedule,
 * post, reply and keyword filters the dispatch loop applies, so a comment no
 * automation would act on never costs a tag lookup (a Graph call on
 * Messenger). The per-user dedup (`replyOncePerUserPerPost`, new-contact
 * checks) is left out on purpose — it is about replying, and must not stop a
 * user's later comments from being counted. So is the mention-count filter,
 * which needs the very lookup this gate exists to spare.
 *
 * The post-hashtag gate is checked last: it may cost a caption fetch, which
 * the cheap synchronous gates spare whenever they already say no.
 */
async function tracksTagsForComment(
  automation: CommentAutomationModel,
  timezone: string,
  comment: TagTrackingComment,
): Promise<boolean> {
  const { postId, commentId, parentId, message, isLive } = comment
  const passesSyncGates =
    automation.options.trackUserTags &&
    commentAutomationService.isWithinSchedule(automation, timezone) &&
    matchPost(automation.post, postId, isLive) &&
    !(
      automation.options.ignoreCommentReplies &&
      isCommentReply(parentId, postId, commentId)
    ) &&
    matchKeywords(
      // A reply rule may take a comment the default keywords would not, so an
      // automation with rules only rules out its excluded keywords here.
      automation.replyRules?.length
        ? MATCH_EVERY_COMMENT
        : automation.includeKeywords,
      automation.excludeKeywords,
      message,
      automation.excludeKeywordsType,
    )
  if (!passesSyncGates) {
    return false
  }
  return (
    (await matchPostHashtags(automation.post, comment.loadPostCaption)) ===
    "matched"
  )
}

async function anyAutomationTracksTags(
  automations: CommentAutomationModel[],
  timezone: string,
  comment: TagTrackingComment,
): Promise<boolean> {
  for (const automation of automations) {
    if (await tracksTagsForComment(automation, timezone, comment)) {
      return true
    }
  }
  return false
}

/**
 * Adds this comment's tag counts to the contact's lifetime counters.
 *
 * Once-per-comment is guaranteed by the comment message itself: the counts
 * are claimed onto its `contentAttributes` BEFORE the contact is incremented,
 * by an UPDATE that only matches while `totalTagged` is still absent — so the
 * contact is incremented only when this run won the claim. A failed or
 * lost claim returns `null` and skips the increment, and claiming first means
 * a crash between the two writes loses one comment's count rather than
 * doubling it on the retry. The claim is a `jsonb ||` merge, never a
 * read-modify-write, so keys other jobs merge into the same row concurrently
 * (e.g. `tiktokHighIntent`) survive it.
 *
 * Never throws: tag tracking is bookkeeping, and a failure here must not cost
 * the comment its reply.
 */
async function trackCommentTags(props: {
  workspaceId: string
  commentId: string
  postId: string
  contactId: string
  messageRepo: Awaited<ReturnType<typeof createMessageRepository>>
  loadCommentMessage: () => Promise<MessageModel | null>
  resolveTagInfo: () => Promise<CommentTagInfo>
}): Promise<void> {
  const { workspaceId, commentId, postId, contactId, messageRepo } = props
  try {
    const commentMessage = await props.loadCommentMessage()
    if (!commentMessage) {
      logger.warn(
        { workspaceId, commentId, postId },
        "Comment automation: incoming comment message row not found, skipping tag tracking",
      )
      return
    }
    // Cheap pre-check that spares the tag lookup on a retry; the claim below
    // is what actually enforces once-per-comment.
    if (typeof commentMessage.contentAttributes?.totalTagged === "number") {
      return
    }

    const { totalTagged, totalNewTagged } = await props.resolveTagInfo()
    const claimed = await messageRepo.claimContentAttributes({
      messageId: commentMessage.id,
      workspaceId,
      createdAt: commentMessage.createdAt,
      guardKey: "totalTagged",
      overlay: { totalTagged, totalNewTagged },
    })
    if (!claimed) {
      logger.warn(
        { workspaceId, commentId, postId, messageId: commentMessage.id },
        "Comment automation: tag counts not claimed (already counted or update failed), skipping counter increment",
      )
      return
    }
    await contactService.incrementTagCounters({
      workspaceId,
      contactId,
      totalTagged,
      totalNewTagged,
    })
  } catch (err) {
    // Not a skip — the replies still go out, just without this comment in
    // the totals. Logged because nothing else would show it.
    logger.error(
      { err, workspaceId, commentId, postId },
      "Failed to track user tags for comment",
    )
  }
}
