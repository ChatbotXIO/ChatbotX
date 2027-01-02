"use client"

import { DELIVERY_CHANNEL_KEY } from "@chatbotx.io/database/partials"
import { previewTextFormatting } from "@chatbotx.io/flow-config"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { ArrowDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useMemo, useRef, useState } from "react"
import {
  type GridComponents,
  Virtuoso,
  type VirtuosoHandle,
} from "react-virtuoso"
import { toast } from "sonner"
import { TranslatedMessage } from "@/features/translation/components/translated-message"
import { useRequestTranslations } from "@/features/translation/hooks/use-request-translations"
import { useWorkspaceId } from "@/hooks/routing"
import { authClient } from "@/lib/auth/auth-client"
import { INBOX_MESSAGES_PER_PAGE } from "../chat/store/chat-store"
import { useChatStore } from "../chat/store/chat-store-provider"
import { ConversationInfo } from "../conversations/components/conversation-info"
import { useConversationParticipants } from "../conversations/hooks/use-conversation-participants"
import {
  composerContactInbox,
  isFailedReplyToReviewRoot,
  isReviewRootMessage,
} from "../conversations/lib/review-thread"
import type { ConversationParticipantResource } from "../conversations/schema/resource"
import { changeMessageAttributesAction } from "./actions/change-message-attributes.action"
import { deleteMessageAction } from "./actions/delete-message.action"
import { editMessageAction } from "./actions/edit-message.action"
import { MessageItem } from "./components/message-item"
import { ResendMessageButton } from "./components/resend-message-button"
import {
  selectConversationTiktokAd,
  TiktokAdCard,
} from "./components/tiktok-ad-card"
import { findLatestMessageIdByAuthor } from "./lib/find-latest-message-id-by-author"
import { canPrivateReplyToComment } from "./lib/private-reply"
import { useReplyChip } from "./lib/use-composer-attachments"
import type { MessageResourceWithRelations } from "./schema/resource"

const START_INDEX = 100_000

const isDeliveredViaSms = (contentAttributes: unknown): boolean =>
  typeof contentAttributes === "object" &&
  contentAttributes !== null &&
  Reflect.get(contentAttributes, DELIVERY_CHANNEL_KEY) === "sms"

export function MessageList() {
  const workspaceId = useWorkspaceId()
  const t = useTranslations()

  const {
    conversations,
    messages,
    loadInitialMessages,
    evidenceTarget,
    finishEvidence,
    messagesConversationId,
    messagesLoadFailedConversationId,
    loadMoreMessages,
    isLoadMoreMessage,
    hasNextMessagePage,
    lastPrependedCount,
    prependSeq,
    activeConversationId,
    setReplyToMessage,
    markMessagesDeleted,
    markMessagesRestored,
    updateMessageText,
    updateMessageAttributes,
  } = useChatStore((state) => state)

  // The small avatar under each member's latest message. Their identity comes
  // from the participants list (shared with the header, one request), the row
  // preview while it loads, and the session user for a message just sent.
  const session = authClient.useSession()
  const participantsQuery = useConversationParticipants(
    workspaceId,
    activeConversationId ?? undefined,
  )
  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  )
  const authorMarkerByMessageId = useMemo(() => {
    const participantByUserId = new Map<
      string,
      ConversationParticipantResource
    >(
      (
        participantsQuery.data?.pages.flatMap((page) => page.data) ??
        activeConversation?.recentParticipants ??
        []
      ).map((participant) => [participant.userId, participant]),
    )
    const sessionUser = session.data?.user
    const markers = new Map<string, ConversationParticipantResource>()
    for (const [authorId, messageId] of findLatestMessageIdByAuthor(messages)) {
      const participant =
        participantByUserId.get(authorId) ??
        (sessionUser?.id === authorId
          ? {
              userId: authorId,
              name: sessionUser.name,
              image: sessionUser.image ?? null,
              lastRepliedAt: new Date(),
            }
          : undefined)
      if (participant) {
        markers.set(messageId, participant)
      }
    }
    return markers
  }, [
    messages,
    participantsQuery.data,
    activeConversation?.recentParticipants,
    session.data?.user,
  ])

  // Asks for the visible inbound messages to be translated; a no-op while
  // translation is off, so the Inbox is unchanged for such workspaces.
  useRequestTranslations()

  // Which channel this conversation belongs to, for the private-reply gate
  // below: the contact inbox the composer sends through (the review's own
  // inbox on a review thread, the first one otherwise).
  const activeChannel =
    activeConversation && composerContactInbox(activeConversation)?.channel
  // Messages a flow sent over SMS (on the contact's own SMS identity, or
  // texted straight to its phone: `deliveryChannel`) and the contact's SMS
  // replies carry an SMS badge in a conversation on another channel; an SMS
  // conversation needs none.
  const smsContactInboxIds = new Set(
    activeChannel === "sms"
      ? []
      : (activeConversation?.contactInboxes ?? [])
          .filter((contactInbox) => contactInbox.channel === "sms")
          .map((contactInbox) => contactInbox.id),
  )
  // Bubbles show formatting the way the contact's channel renders it, so the
  // inbox matches what the contact sees.
  const bubbleFormatting = previewTextFormatting(activeChannel)
  const tiktokAd = selectConversationTiktokAd(
    activeConversation?.contactInboxes,
  )

  const { execute: deleteMessage } = useAction(
    deleteMessageAction.bind(null, workspaceId, activeConversationId ?? ""),
    {
      onSuccess: () => {
        toast.success(t("messages.deleteMessageSuccess"))
      },
      onError: ({ error, input }) => {
        markMessagesRestored([input.id])
        toast.error(error.serverError)
      },
    },
  )

  const { execute: editMessage } = useAction(
    editMessageAction.bind(null, workspaceId, activeConversationId ?? ""),
    {
      onSuccess: ({ data }) => {
        if (data?.messageId) {
          updateMessageText(data.messageId, data.newText, {
            newAttachmentPath: data.newAttachmentPath,
            newAttachmentPublicUrl: data.newAttachmentPublicUrl,
            newAttachmentMimeType: data.newAttachmentMimeType,
            newAttachmentWidth: data.newAttachmentWidth,
            newAttachmentHeight: data.newAttachmentHeight,
            removedAttachment: data.removedAttachment,
          })
        }
        toast.success(t("messages.editMessageSuccess"))
      },
      onError: ({ error }) => {
        toast.error(error.serverError)
      },
    },
  )

  const { execute: changeMessageAttributes } = useAction(
    changeMessageAttributesAction.bind(
      null,
      workspaceId,
      activeConversationId ?? "",
    ),
    {
      onSuccess: ({ data, input }) => {
        if (data?.messageId) {
          const current = messages.find((m) => m.id === data.messageId)
          const currentAttrs =
            (current?.attributes as {
              liked?: boolean
              hidden?: boolean
            } | null) ?? {}
          updateMessageAttributes(data.messageId, {
            liked:
              input.liked === undefined
                ? (currentAttrs.liked ?? false)
                : input.liked,
            hidden:
              input.hidden === undefined
                ? (currentAttrs.hidden ?? false)
                : input.hidden,
          })
        }
      },
      onError: ({ error }) => {
        toast.error(error.serverError)
      },
    },
  )

  const pickReply = useReplyChip(activeConversationId)

  const handleReplyComment = (comment: { commentId: string; text: string }) => {
    const message = messages.find((m) => m.sourceId === comment.commentId)
    if (message) {
      pickReply(message)
    }
  }

  const handlePrivateReplyComment = (comment: {
    commentId: string
    text: string
  }) => {
    const message = messages.find((m) => m.sourceId === comment.commentId)
    if (message) {
      pickReply(message, true)
    }
  }

  const handleDeleteComment = ({
    id,
    createdAt,
  }: {
    id: string
    createdAt: Date
  }) => {
    markMessagesDeleted([id])
    deleteMessage({
      id,
      createdAt,
    })
  }

  const handleEditMessage = (message: {
    id: string
    createdAt: Date
    text: string
    newAttachmentPath?: string
    newAttachmentPublicUrl?: string
    newAttachmentMimeType?: string
    newAttachmentName?: string
    newAttachmentSize?: number
    removeAttachment?: boolean
  }) => {
    editMessage({
      messageId: message.id,
      createdAt: message.createdAt,
      newText: message.text,
      newAttachmentPath: message.newAttachmentPath,
      newAttachmentPublicUrl: message.newAttachmentPublicUrl,
      newAttachmentMimeType: message.newAttachmentMimeType,
      newAttachmentName: message.newAttachmentName,
      newAttachmentSize: message.newAttachmentSize,
      removeAttachment: message.removeAttachment,
    })
  }

  const handleChangeLikeState = (message: MessageResourceWithRelations) => {
    const current =
      (message.attributes as { liked?: boolean; hidden?: boolean } | null) ?? {}
    changeMessageAttributes({
      messageId: message.id,
      createdAt: message.createdAt,
      liked: !current.liked,
    })
  }

  const handleChangeHideState = (message: MessageResourceWithRelations) => {
    const current =
      (message.attributes as { liked?: boolean; hidden?: boolean } | null) ?? {}
    changeMessageAttributes({
      messageId: message.id,
      createdAt: message.createdAt,
      hidden: !current.hidden,
    })
  }

  const [firstItemIndex, setFirstItemIndex] = useState(START_INDEX)
  const prevLengthRef = useRef(0)
  const pendingPrependSeqRef = useRef<number | null>(null)
  const didAutoSelectCommentRef = useRef(false)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)
  // Mirrors `isAtBottom` so the message-length effect can read it without
  // re-running on every scroll.
  const isAtBottomRef = useRef(true)
  const [hasUnseenIncoming, setHasUnseenIncoming] = useState(false)

  const handleAtBottomStateChange = (atBottom: boolean) => {
    isAtBottomRef.current = atBottom
    setIsAtBottom(atBottom)
    if (atBottom) {
      setHasUnseenIncoming(false)
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: wip
  useEffect(() => {
    setFirstItemIndex(START_INDEX)
    handleAtBottomStateChange(true)
    prevLengthRef.current = 0
    pendingPrependSeqRef.current = null
    didAutoSelectCommentRef.current = false
    if (activeConversationId) {
      loadInitialMessages(workspaceId, INBOX_MESSAGES_PER_PAGE)
    }
  }, [activeConversationId])

  // biome-ignore lint/correctness/useExhaustiveDependencies: only runs once per conversation activation
  useEffect(() => {
    if (didAutoSelectCommentRef.current) {
      return
    }
    if (messages.length === 0) {
      return
    }
    didAutoSelectCommentRef.current = true
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (
        message.messageType === "incoming" &&
        message.type === "comment" &&
        message.deletedAt == null &&
        message.sourceId
      ) {
        setReplyToMessage(message)
        break
      }
    }
  }, [messages])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to list growth and accepted prepend tokens only
  useEffect(() => {
    const previousLength = prevLengthRef.current
    const lengthDelta = messages.length - previousLength
    const isAcceptedPrepend = pendingPrependSeqRef.current === prependSeq
    const appendedCount = isAcceptedPrepend
      ? lengthDelta - lastPrependedCount
      : lengthDelta

    if (isAcceptedPrepend) {
      setFirstItemIndex((index) => index - lastPrependedCount)
      pendingPrependSeqRef.current = null
    }
    if (
      appendedCount > 0 &&
      previousLength > 0 &&
      !isAtBottomRef.current &&
      messages.at(-1)?.messageType === "incoming"
    ) {
      // A contact message was appended while the agent is reading older
      // history — flag it so the scroll-to-bottom button draws attention.
      setHasUnseenIncoming(true)
    }
    prevLengthRef.current = messages.length
  }, [lastPrependedCount, messages.length, prependSeq])

  const loadMoreItems = () => {
    if (isLoadMoreMessage || !hasNextMessagePage || messages.length === 0) {
      return
    }
    pendingPrependSeqRef.current = prependSeq + 1
    loadMoreMessages(workspaceId, INBOX_MESSAGES_PER_PAGE)
  }

  const [highlight, setHighlight] = useState<typeof evidenceTarget>(null)
  const progress = useRef({ nonce: 0, pages: 0 })
  useEffect(() => {
    if (!highlight) {
      return
    }
    const timer = setTimeout(() => setHighlight(null), 2500)
    return () => clearTimeout(timer)
  }, [highlight])
  useEffect(() => {
    if (
      !evidenceTarget ||
      evidenceTarget.workspaceId !== workspaceId ||
      evidenceTarget.conversationId !== activeConversationId
    ) {
      return
    }
    const { nonce, messageId } = evidenceTarget
    if (progress.current.nonce !== nonce) {
      progress.current = { nonce, pages: 0 }
    }
    const fail = (
      key:
        | "conversationIntelligence.sourceUnavailable"
        | "conversationIntelligence.sourceLimit"
        | "conversationIntelligence.error"
        | "conversationIntelligence.forbidden",
    ) => {
      if (finishEvidence(nonce)) {
        toast.error(t(key))
      }
    }
    if (messagesLoadFailedConversationId === activeConversationId) {
      fail("conversationIntelligence.error")
      return
    }
    if (messagesConversationId !== activeConversationId || isLoadMoreMessage) {
      return
    }
    const index = messages.findIndex((message) => message.id === messageId)
    if (index >= 0) {
      if (!virtuosoRef.current) {
        fail("conversationIntelligence.error")
        return
      }
      if (finishEvidence(nonce)) {
        virtuosoRef.current.scrollToIndex({
          index,
          align: "center",
          behavior: "smooth",
        })
        setHighlight(evidenceTarget)
      }
      return
    }
    if (!hasNextMessagePage) {
      fail("conversationIntelligence.sourceUnavailable")
      return
    }
    if (progress.current.pages >= 20) {
      fail("conversationIntelligence.sourceLimit")
      return
    }
    progress.current.pages += 1
    loadMoreMessages(workspaceId, INBOX_MESSAGES_PER_PAGE).catch((error) =>
      fail(
        error?.status === 403
          ? "conversationIntelligence.forbidden"
          : "conversationIntelligence.error",
      ),
    )
  }, [
    activeConversationId,
    evidenceTarget,
    finishEvidence,
    hasNextMessagePage,
    isLoadMoreMessage,
    loadMoreMessages,
    messages,
    messagesConversationId,
    messagesLoadFailedConversationId,
    t,
    workspaceId,
  ])

  const scrollToBottom = () => {
    virtuosoRef.current?.scrollToIndex({
      index: "LAST",
      align: "end",
      behavior: "smooth",
    })
  }

  return (
    // `min-h-0`: Virtuoso's scroller is `height: 100%`, so without it this item
    // is floored at the full list height and pushes the composer below the fold
    // instead of scrolling inside itself.
    <div className="relative flex min-h-0 flex-1 flex-col px-3">
      {tiktokAd ? <TiktokAdCard ad={tiktokAd} /> : null}
      <Virtuoso
        alignToBottom={true}
        atBottomStateChange={handleAtBottomStateChange}
        atBottomThreshold={100}
        components={{
          Footer: MessageComponentFooter,
          List: MessageComponentList,
          Header: MessageComponentHeader,
        }}
        data={messages}
        firstItemIndex={firstItemIndex}
        followOutput
        initialTopMostItemIndex={{ index: "LAST" }}
        itemContent={(_, message) => (
          <div
            className={cn(
              "pb-1.5",
              highlight?.conversationId === activeConversationId &&
                highlight.messageId === message.id &&
                "rounded-md ring-2 ring-primary",
            )}
          >
            <TranslatedMessage message={message}>
              {(translation) => (
                <MessageItem
                  authorMarker={authorMarkerByMessageId.get(message.id)}
                  canPrivateReply={(comment) =>
                    canPrivateReplyToComment({
                      channel: activeChannel,
                      conversationKind: conversationKindOfSource(
                        activeConversation?.sourceId,
                      ),
                      message: comment,
                    })
                  }
                  isFailedReviewRootReply={isFailedReplyToReviewRoot(
                    message,
                    messages,
                    activeConversation?.review,
                  )}
                  isReviewRoot={isReviewRootMessage(
                    message,
                    activeConversation?.review,
                  )}
                  key={message.id}
                  message={message}
                  onChangeHide={() => handleChangeHideState(message)}
                  onChangeLike={() => handleChangeLikeState(message)}
                  onDelete={() => {
                    handleDeleteComment({
                      id: message.id,
                      createdAt: message.createdAt,
                    })
                  }}
                  onEdit={handleEditMessage}
                  onPrivateReply={handlePrivateReplyComment}
                  onReply={handleReplyComment}
                  renderResend={(failed) => (
                    <ResendMessageButton message={failed} />
                  )}
                  textFormatting={
                    message.type === "comment" ? undefined : bubbleFormatting
                  }
                  translation={translation}
                  viaSms={
                    activeChannel !== "sms" &&
                    (smsContactInboxIds.has(message.contactInboxId) ||
                      isDeliveredViaSms(message.contentAttributes))
                  }
                />
              )}
            </TranslatedMessage>
          </div>
        )}
        ref={virtuosoRef}
        startReached={loadMoreItems}
      />
      {!isAtBottom && messages.length > 0 && (
        <Button
          aria-label={t("actions.scrollToBottom")}
          className={cn(
            "absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-md",
            hasUnseenIncoming && "animate-bounce",
          )}
          onClick={scrollToBottom}
          size="icon"
          title={t("actions.scrollToBottom")}
          type="button"
          variant="default"
        >
          <ArrowDownIcon />
          {hasUnseenIncoming && (
            <span className="absolute -top-0.5 -right-0.5 flex size-3">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-75" />
              <span className="relative inline-flex size-3 rounded-full border-2 border-background bg-destructive" />
            </span>
          )}
        </Button>
      )}
    </div>
  )
}

const MessageComponentHeader: GridComponents["Header"] = () => {
  const { isLoadMoreMessage } = useChatStore((state) => state)

  return (
    <div className="pt-3">
      <ConversationInfo />
      {isLoadMoreMessage && (
        <div className="flex items-center space-x-2 px-3 py-2">
          <Skeleton className="h-8 w-3/5 rounded-xl" />
        </div>
      )}
    </div>
  )
}

const MessageComponentFooter: GridComponents["Footer"] = () => (
  <div className="h-3" />
)

const MessageComponentList: GridComponents["List"] = ({
  children,
  ...props
}) => (
  <div {...props} className="virtuoso-item-list flex flex-col">
    {children}
  </div>
)
