"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import {
  closedSendOptionStepTypes,
  resolveConversationMessagingWindow,
} from "@chatbotx.io/sdk"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useIsTouchDevice } from "@chatbotx.io/ui/hooks/use-touch-device"
import { createId } from "@chatbotx.io/utils"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import {
  checkInboxImages,
  getInboxImageLimit,
  type InboxImageCheckResult,
  isImageMimeType,
  resolveInboxReplyKind,
} from "@chatbotx.io/utils/inbox-image-support"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import {
  HandIcon,
  ImageIcon,
  LanguagesIcon,
  Loader2Icon,
  LockIcon,
  PaperclipIcon,
  ReplyIcon,
  SendHorizonalIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Controller, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { ReviewComposerNotice } from "@/features/conversations/components/review-thread-parts"
import { useThreadControl } from "@/features/conversations/hooks/use-thread-control"
import {
  composerContactInbox,
  reviewComposerBlock,
} from "@/features/conversations/lib/review-thread"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import type { ListFilesResponse } from "@/features/media-library/schema"
import { ManualCapiSignalPopover } from "@/features/meta-conversions/components/manual-capi-signal-popover"
import { QuickRepliesPopover } from "@/features/saved-replies/quick-replies-popover"
import type { SavedReplyResource } from "@/features/saved-replies/schema/resource"
import { ComposerTargetLanguage } from "@/features/translation/components/composer-target-language"
import { ComposerTranslationPreview } from "@/features/translation/components/composer-translation-preview"
import { useConversationTranslation } from "@/features/translation/hooks/use-conversation-translation"
import { useTranslationPreview } from "@/features/translation/hooks/use-translation-preview"
import { useTranslationPreviewPreference } from "@/features/translation/hooks/use-translation-preview-preference"
import {
  resolveComposerTranslation,
  willTranslateSend,
} from "@/features/translation/lib/composer-translation"
import { decidePreviewSend } from "@/features/translation/lib/preview-send"
import { useTranslationUiStore } from "@/features/translation/store/translation-ui-store"
import { authClient } from "@/lib/auth/auth-client"
import { shouldSendOnEnter } from "@/lib/keyboard/should-send-on-enter"
import { useChatStore } from "../../chat/store/chat-store-provider"
import { createMessageAction } from "../actions/create-message.action"
import {
  discardHeldSends,
  enqueueSend,
  isSendQueueLocked,
  resumeSendQueue,
} from "../lib/send-queue"
import { createMessageWithRoutingBypassRequest } from "../schema/mutation"
import type { MessageResource } from "../schema/resource"
import { ComposerTagGrid } from "./composer-tag-grid"
import { FileUploadPreview } from "./file-upload"
import { InputMenu, SendFlowDialogTrigger } from "./input-menu"
import { MediaFilePreview } from "./media-file-preview"
import { SendQueueNotice } from "./send-queue-notice"
import { ThreadControlLockedComposer } from "./thread-control-locked-composer"

// Media Library selection metadata kept for preview purposes only. The form
// field only carries `mediaFileIds` (the DB ids sent to the server) — the
// action submits the resolver-parsed form values directly, so display-only
// fields like url/name can't live on the form.
type SelectedMediaFile = Pick<
  ListFilesResponse["data"][number],
  "id" | "url" | "mimeType" | "name"
>

export const MessageInput = () => {
  const t = useTranslations()
  const session = authClient.useSession()

  const isTouchDevice = useIsTouchDevice()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileUploadRef = useRef<HTMLInputElement>(null)
  const [selectedMediaFiles, setSelectedMediaFiles] = useState<
    SelectedMediaFile[]
  >([])

  const {
    appendMessage,
    markMessagesDeleted,
    updateConversationViaMessage,
    activeConversationId,
    conversations,
    replyToMessage,
    setReplyToMessage,
    isPrivateReply,
    messages,
    sendQueues,
    updateSendQueue,
  } = useChatStore((state) => state)

  const lastContactComment = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (
        m.messageType === "incoming" &&
        m.type === "comment" &&
        m.deletedAt == null &&
        m.id
      ) {
        return m
      }
    }
    return null
  }, [messages])

  // Memoize active conversation to prevent unnecessary re-renders
  const conversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  )

  // The contact inbox the reply goes through: on a review thread the review's
  // own, not the contact's first (see `composerContactInbox`).
  const sendInbox = conversation
    ? composerContactInbox(conversation)
    : undefined
  const channel = sendInbox?.channel
  const threadControl = useThreadControl(conversation, channel)

  // A send with a reply target (picked, or the last contact comment that
  // `sendMessage` falls back to) goes out as a comment reply, which carries
  // fewer images than a message thread on most channels. A private reply is
  // a DM to the commenter instead, so it gets the DM-like limit.
  const replyKind = resolveInboxReplyKind({
    channel: channelTypes.safeParse(channel).data,
    hasReplyTarget: Boolean(replyToMessage ?? lastContactComment),
    isPrivateReply: Boolean(replyToMessage && isPrivateReply),
  })
  // A plain string (not the safeParse result object), so callbacks depending
  // on it keep their identity across keystrokes.
  const channelType = useMemo(() => {
    const parsed = channelTypes.safeParse(channel)
    return parsed.success ? parsed.data : undefined
  }, [channel])
  const imageLimit = channelType
    ? getInboxImageLimit({ channel: channelType, kind: replyKind })
    : undefined
  const channelLabel = channelType
    ? t(`fields.${channelType}.label`)
    : (channel ?? "")

  const imageLimitMessage = useCallback(
    (result: Exclude<InboxImageCheckResult, { ok: true }>) =>
      result.reason === "imagesNotSupported"
        ? t("messages.imagesNotSupportedOnChannel", { channel: channelLabel })
        : t("messages.tooManyImagesOnChannel", {
            channel: channelLabel,
            max: result.max,
          }),
    [channelLabel, t],
  )

  // The agent dismissed the standby lock (stored routing state may be stale):
  // the next send bypasses the worker's thread-control gate.
  const [routingLockDismissed, setRoutingLockDismissed] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on conversation switch
  useEffect(() => {
    setRoutingLockDismissed(false)
  }, [activeConversationId])
  const isThreadLocked = Boolean(threadControl?.isLocked)
  // BizAI (Meta AI) standby on an inline-reply channel (Messenger): once the
  // agent reveals the composer, a reply goes out tagged HUMAN_AGENT (no
  // handover take). Drives the highlighted notice + the send-gate bypass.
  const takeOverOnSend = Boolean(threadControl?.inlineReplyTakesOver)

  const defaultValues = useMemo(
    () => ({
      text: "",
      files: [],
      mediaFileIds: undefined,
      replyToMessageId: undefined,
      replyToMessageCreatedAt: undefined,
      isPrivateReply: undefined,
    }),
    [],
  )

  const { form } = useHookFormAction(
    createMessageAction.bind(
      null,
      conversation?.workspaceId ?? "",
      conversation?.id ?? "",
    ),
    zodResolver(createMessageWithRoutingBypassRequest),
    {
      formProps: {
        defaultValues,
      },
      errorMapProps: {},
    },
  )

  // Sync replyToMessage store state → form field and focus input
  useEffect(() => {
    form.setValue("replyToMessageId", replyToMessage?.id ?? undefined)
    form.setValue(
      "replyToMessageCreatedAt",
      replyToMessage?.createdAt ?? undefined,
    )
    form.setValue("isPrivateReply", replyToMessage ? isPrivateReply : undefined)
    if (replyToMessage) {
      textareaRef.current?.focus()
    }
  }, [form, replyToMessage, isPrivateReply])

  // Inbox translation. All of it is inert while the workspace has translation
  // off: the chip is hidden, no preview runs, and `translate` is never added to
  // the message, so the composer sends exactly what it did before.
  const conversationTranslation = useConversationTranslation()
  const draftText = useWatch({ control: form.control, name: "text" })
  const draftFiles = useWatch({ control: form.control, name: "files" })
  const composerTranslation = resolveComposerTranslation({
    workspaceEnabled: conversationTranslation.workspaceEnabled,
    conversationEnabled: conversationTranslation.conversationEnabled,
    language: conversationTranslation.language,
    workspaceLanguage: conversationTranslation.workspaceLanguage,
    hasFiles:
      selectedMediaFiles.length > 0 ||
      (Array.isArray(draftFiles) && draftFiles.length > 0),
    isCommentOrPrivateReply: Boolean(replyToMessage ?? lastContactComment),
  })
  const translatesSend = willTranslateSend(composerTranslation)
  const [previewEnabled, setPreviewEnabled] = useTranslationPreviewPreference()
  const {
    preview: translationPreview,
    translate: translatePreview,
    edit: editPreview,
    reset: resetPreview,
  } = useTranslationPreview({
    conversationId: activeConversationId,
    text: draftText ?? "",
    language:
      composerTranslation.kind === "active"
        ? composerTranslation.language
        : null,
    enabled: previewEnabled && composerTranslation.kind === "active",
  })
  const isDetectingLanguage = useTranslationUiStore((state) =>
    Object.values(state.entries).some((entry) => entry.state === "pending"),
  )

  // Memoize emoji selection handler
  const setContent = useCallback(
    (value: string, insert = false) => {
      const element = textareaRef.current
      if (!element) {
        return
      }

      if (!insert) {
        form.setValue("text", value, {
          shouldValidate: true,
        })
        return
      }

      const text = element.value
      const before = text.slice(0, element.selectionStart)
      const after = text.slice(element.selectionStart)

      form.setValue("text", `${before}${value}${after}`, {
        shouldValidate: true,
      })
    },
    [form],
  )

  // Fills the composer with a saved reply: its text replaces the draft and
  // its images replace any picked attachment. Images the conversation can't
  // send are dropped up front, with a toast saying why.
  const applySavedReply = useCallback(
    (savedReply: SavedReplyResource) => {
      setContent(savedReply.text)
      if (savedReply.images.length === 0) {
        return
      }

      const keptImages = savedReply.images.slice(
        0,
        imageLimit ?? savedReply.images.length,
      )
      if (keptImages.length < savedReply.images.length && channelType) {
        const result = checkInboxImages({
          channel: channelType,
          kind: replyKind,
          imageCount: savedReply.images.length,
        })
        if (!result.ok) {
          toast.error(imageLimitMessage(result), {
            description: t("messages.savedReplyImagesRemoved"),
          })
        }
      }
      if (keptImages.length === 0) {
        return
      }

      form.setValue("files", [])
      setSelectedMediaFiles(
        keptImages.map((image) => ({
          id: image.mediaLibraryFileId,
          url: image.url,
          mimeType: image.mimeType,
          name: image.name,
        })),
      )
      form.setValue(
        "mediaFileIds",
        keptImages.map((image) => image.mediaLibraryFileId),
        { shouldValidate: true },
      )
    },
    [
      channelType,
      form,
      imageLimit,
      imageLimitMessage,
      replyKind,
      setContent,
      t,
    ],
  )

  // Memoize attachment click handler
  const onClickAttachment = useCallback(() => {
    if (fileUploadRef.current) {
      // biome-ignore lint/suspicious/noExplicitAny: wip
      ;(fileUploadRef.current as any).openFileDialog() // Trigger the file dialog
    }
  }, [])

  // BizAI (Meta AI) is NOT a Handover Protocol owner, so there is no
  // `take_thread_control` to call (it would fail with "routing not enabled").
  // The human agent just replies with the HUMAN_AGENT tag: bypass our local
  // send gate, and the channel tags the send from this same metadata flag.
  const bypassThreadControlLock =
    takeOverOnSend || (routingLockDismissed && isThreadLocked)
      ? true
      : undefined

  const appendOptimistic = useCallback(
    (input: {
      clientId?: string | undefined
      isPrivateReply?: boolean | undefined
      text?: string | undefined
    }): string | undefined => {
      if (!(input.text && input.clientId) || input.isPrivateReply) {
        return
      }

      const optimisticMessage: MessageResource = {
        text: input.text,
        id: createId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId: conversation?.workspaceId ?? "",
        sourceId: null,
        contactInboxId: "",
        conversationId: conversation?.id ?? "",
        contentAttributes: null,
        messageType: "outgoing",
        contentType: "text",
        senderType: "user",
        senderId: session?.data?.user.id ?? null,
        clientId: input.clientId,
        deletedAt: null,
        type: "message",
        parentId: null,
        attributes: null,
        sendError: null,
      }
      appendMessage(optimisticMessage)
      updateConversationViaMessage(optimisticMessage)
      return optimisticMessage.id
    },
    [
      appendMessage,
      conversation,
      session?.data?.user.id,
      updateConversationViaMessage,
    ],
  )

  const sendQueue = activeConversationId
    ? sendQueues[activeConversationId]
    : undefined
  // Messages are held behind a failed (or unconfirmed) one: sending more would
  // only pile on, so the composer waits for the person's decision.
  const isSendLocked = sendQueue ? isSendQueueLocked(sendQueue) : false

  const sendMessage = useCallback(async () => {
    if (isSendLocked) {
      return
    }
    // With the translation preview on, Enter first translates and shows it; the
    // next Enter sends what was shown. Off (or nothing to translate), this is a
    // plain send.
    const previewStep = decidePreviewSend({
      previewEnabled,
      translationActive: composerTranslation.kind === "active",
      text: form.getValues("text") ?? "",
      language:
        composerTranslation.kind === "active"
          ? composerTranslation.language
          : null,
      preview: translationPreview,
    })
    if (previewStep === "wait") {
      return
    }
    if (previewStep === "translate") {
      await translatePreview()
      return
    }
    // Same check as the server, done here so the agent sees which channel
    // refuses the images before anything is sent.
    if (channelType) {
      const attachedFiles = form.getValues("files")
      const imageCount =
        selectedMediaFiles.filter((file) => isImageMimeType(file.mimeType))
          .length +
        (Array.isArray(attachedFiles)
          ? attachedFiles.filter((file) => isImageMimeType(file.type)).length
          : 0)
      const result = checkInboxImages({
        channel: channelType,
        kind: replyKind,
        imageCount,
      })
      if (!result.ok) {
        toast.error(imageLimitMessage(result))
        return
      }
    }

    const replyTarget = replyToMessage ?? lastContactComment
    // Captured now, with the rest of the message: the box is cleared at once
    // and the queue sends later, so a preview or setting changed after Enter
    // must not change a message that is already queued. A translation the
    // agent reviewed is sent as is, but only when it still matches the sentence
    // and the language; otherwise the server translates again.
    const reviewedTranslation =
      translationPreview.status === "ready" &&
      composerTranslation.kind === "active" &&
      translationPreview.language === composerTranslation.language &&
      translationPreview.translated.trim() !== ""
        ? {
            text: translationPreview.translated.trim(),
            targetLanguage: composerTranslation.language,
          }
        : undefined
    const values = {
      ...form.getValues(),
      clientId: createId(),
      bypassThreadControlLock,
      replyToMessageId: replyTarget?.id,
      replyToMessageCreatedAt: replyTarget?.createdAt ?? undefined,
      isPrivateReply: replyToMessage ? isPrivateReply : undefined,
      ...(translatesSend
        ? { translate: true, editedTranslation: reviewedTranslation }
        : {}),
    }
    const parsed = createMessageWithRoutingBypassRequest.safeParse(values)
    if (!parsed.success) {
      await form.trigger()
      return
    }

    if (!conversation) {
      return
    }

    // Everything the message needs is in `parsed.data` (files, media, reply
    // target, routing bypass), so the composer can be cleared at once: the
    // queue sends it, in order, when its turn comes.
    const optimisticMessageId = appendOptimistic(parsed.data)
    updateSendQueue(conversation.id, (queue) =>
      enqueueSend(queue, {
        clientId: values.clientId,
        input: parsed.data,
        optimisticMessageId,
      }),
    )
    form.setValue("text", "")
    form.setValue("files", [])
    form.setValue("mediaFileIds", [])
    setSelectedMediaFiles([])
    setReplyToMessage(null)
    resetPreview()
    textareaRef.current?.focus()
  }, [
    appendOptimistic,
    composerTranslation,
    previewEnabled,
    resetPreview,
    translatePreview,
    translatesSend,
    translationPreview,
    bypassThreadControlLock,
    channelType,
    conversation,
    form,
    imageLimitMessage,
    isPrivateReply,
    isSendLocked,
    lastContactComment,
    replyToMessage,
    replyKind,
    selectedMediaFiles,
    setReplyToMessage,
    updateSendQueue,
  ])

  // Memoize keyboard handler
  const onKeyDown = useCallback(
    async (e: KeyboardEvent) => {
      if (!shouldSendOnEnter(e, isTouchDevice)) {
        return
      }

      e.preventDefault()
      await sendMessage()
    },
    [isTouchDevice, sendMessage],
  )

  const isInstagramPostComment =
    channel === "instagram" &&
    conversationKindOfSource(conversation?.sourceId) === "comment"

  // The messaging window is the one `resolveMessagingWindow` the server's send
  // gate and the API's `messagingWindow` field use, run here on the contact
  // inbox the store already holds: the realtime patch of
  // `lastIncomingMessageAt` therefore reopens the composer without a refetch.
  const lastIncomingMessageAt = sendInbox?.lastIncomingMessageAt
  const sourceId = conversation?.sourceId

  // clockTick only invalidates `messagingWindow` at the next boundary: `now`
  // is read at render time, so without it a window that expires while the
  // composer is open would never be noticed.
  const [clockTick, setClockTick] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: clockTick is the invalidation trigger
  const messagingWindow = useMemo(
    () =>
      resolveConversationMessagingWindow({
        channel: channel ?? "",
        sourceId,
        lastIncomingMessageAt,
      }),
    [channel, sourceId, lastIncomingMessageAt, clockTick],
  )

  const windowChangesAtMs = messagingWindow?.changesAt?.getTime() ?? null
  useEffect(() => {
    if (windowChangesAtMs === null) {
      return
    }
    // +1ms: the window is still open at exactly `changesAt`.
    const delay = windowChangesAtMs + 1 - Date.now()
    if (delay <= 0) {
      return
    }
    // setTimeout overflows past ~24.8 days; the longest boundary is 7 days.
    const timeout = setTimeout(() => setClockTick((t) => t + 1), delay)
    return () => clearTimeout(timeout)
  }, [windowChangesAtMs])

  const isMessagingWindowClosed = messagingWindow?.state === "closed"
  // Outside the window only a template-first flow can be sent, if the channel
  // allows one (`closedSendOptions`).
  const [templateStartType] = closedSendOptionStepTypes(
    messagingWindow.closedSendOptions,
  )
  // Meta DMs close after the 7-day human-agent window; the copy differs.
  const isMetaDmWindowClosed =
    isMessagingWindowClosed &&
    (channel === "messenger" || channel === "instagram")

  // Check if a media file (device upload or Media Library pick) is attached
  const files = useWatch({
    control: form.control,
    name: "files",
  })
  const hasFiles =
    selectedMediaFiles.length > 0 || (Array.isArray(files) && files.length > 0)

  // Early return if no active conversation
  if (!activeConversationId) {
    return null
  }

  // Tagging does not depend on the send window or thread ownership, so the
  // grid is shown in every composer state below.
  const tagGrid = conversation ? (
    <ComposerTagGrid
      contactId={conversation.contact?.id ?? null}
      isContactBlocked={Boolean(conversation.contact?.blockedAt)}
      key={`tag-grid-${conversation.id}`}
      workspaceId={conversation.workspaceId}
    />
  ) : null

  // Signals depend on neither the messaging window (a purchase often lands days
  // after the last message) nor the thread owner, so the button also shows
  // wherever the composer is replaced by a notice.
  const manualCapiSignal = conversation ? (
    <ManualCapiSignalPopover
      channels={conversation.contactInboxes.map((inbox) => inbox.channel)}
      conversationId={conversation.id}
      workspaceId={conversation.workspaceId}
    />
  ) : null

  // Another responder owns the WhatsApp thread: replies are paused until an
  // explicit take-over. Placed before the window-closed branches and after
  // every hook, so the form (and its draft) survives the lock.
  if (conversation && threadControl?.isLocked && !routingLockDismissed) {
    return (
      <>
        {tagGrid}
        <ThreadControlLockedComposer
          channel={threadControl.channel}
          contactInboxId={threadControl.contactInboxId}
          conversationId={conversation.id}
          inboxId={threadControl.inboxId}
          // Keyed per conversation so a take-over spinner or inline refusal
          // never carries over when the agent switches conversations.
          key={conversation.id}
          onDismiss={() => setRoutingLockDismissed(true)}
          // BizAI: "Take over" reveals the composer; the real take is on send.
          revealOnTakeOver={takeOverOnSend}
          workspaceId={conversation.workspaceId}
        />
        {manualCapiSignal && (
          <div className="flex justify-end px-2 pb-2">{manualCapiSignal}</div>
        )}
      </>
    )
  }

  // Without a composer there is no chip: keep the translation settings reachable
  // under the notice (turn translation on or off, show originals). Nothing is
  // sent from here, so the preview option is left out.
  const translationSettingsEntry =
    conversation && composerTranslation.kind !== "hidden" ? (
      <div className="flex justify-end px-2 pb-2">
        <ComposerTargetLanguage
          conversation={conversation}
          onPreviewEnabledChange={setPreviewEnabled}
          previewEnabled={previewEnabled}
          showPreviewOption={false}
          state={composerTranslation}
        />
      </div>
    ) : null

  // A phone call carries no typed messages: the server refuses them too.
  if (channel === "voice") {
    return (
      <div className="m-3 shrink-0 rounded-xl border pt-2">
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <p className="text-muted-foreground text-sm">
            {t("messages.voiceComposerDisabled")}
          </p>
        </div>
        {translationSettingsEntry}
      </div>
    )
  }

  // A review the reviewer removed, a disconnected Page, or a review the server
  // no longer has: the server refuses the reply, so the composer says so.
  const reviewBlock = conversation ? reviewComposerBlock(conversation) : null
  if (reviewBlock) {
    return (
      <div className="m-3 shrink-0 rounded-xl border pt-2">
        {tagGrid}
        <ReviewComposerNotice block={reviewBlock} />
        {translationSettingsEntry}
      </div>
    )
  }

  // A contact that has not opted in to SMS cannot be texted: the server
  // refuses the send too (`SMS_OPT_IN_REQUIRED`).
  if (channel === "sms" && conversation?.contact?.smsOptIn === false) {
    return (
      <div className="m-3 shrink-0 rounded-xl border pt-2">
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <p className="text-muted-foreground text-sm">
            {t("messages.smsOptInRequired")}
          </p>
        </div>
        {translationSettingsEntry}
      </div>
    )
  }

  if (isMetaDmWindowClosed) {
    return (
      <div className="m-3 shrink-0 rounded-xl border pt-2">
        {tagGrid}
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <p className="text-muted-foreground text-sm">
            {t("messages.humanAgentWindowExpired")}
          </p>
          {manualCapiSignal}
        </div>
        {translationSettingsEntry}
      </div>
    )
  }

  if (isMessagingWindowClosed) {
    return (
      <div className="m-3 shrink-0 rounded-xl border pt-2">
        {tagGrid}
        <div className="flex flex-col items-center justify-center gap-3 px-4 py-6 text-center">
          <p className="text-muted-foreground text-sm">
            {t("messages.messagingWindowClosed")}
          </p>
          {templateStartType && (
            // Outside the window only an approved template goes out.
            <SendFlowDialogTrigger templateStartType={templateStartType}>
              <Button type="button" variant="outline">
                <WorkflowIcon aria-hidden />
                {t("actions.sendFlow")}
              </Button>
            </SendFlowDialogTrigger>
          )}
          {manualCapiSignal}
        </div>
        {translationSettingsEntry}
      </div>
    )
  }

  return (
    <div className="m-3 shrink-0 rounded-xl border pt-2">
      {tagGrid}
      <Form {...form}>
        <form
          aria-label="Message input form"
          className="flex w-full flex-col"
          onSubmit={async (e) => {
            e.preventDefault()
            await sendMessage()
          }}
        >
          {takeOverOnSend && (
            <p className="mx-2.5 mb-1 flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 font-semibold text-primary text-sm">
              <HandIcon aria-hidden className="size-4 shrink-0" />
              {t("conversationRouting.composer.aiStandbyHint")}
            </p>
          )}
          {sendQueue && isSendLocked && activeConversationId && (
            <SendQueueNotice
              heldCount={sendQueue.waiting.length}
              onContinue={() =>
                updateSendQueue(activeConversationId, (queue) =>
                  resumeSendQueue(queue, Date.now()),
                )
              }
              onDiscard={() => {
                // The rows shown for the dropped messages must go too, or they
                // would sit in the thread looking sent.
                markMessagesDeleted(
                  sendQueue.waiting.flatMap((item) =>
                    item.optimisticMessageId ? [item.optimisticMessageId] : [],
                  ),
                )
                updateSendQueue(activeConversationId, discardHeldSends)
              }}
              reason={sendQueue.holdReason}
            />
          )}
          {composerTranslation.kind === "unknownLanguage" && (
            <p className="mx-2.5 mb-1 flex items-center gap-1.5 text-muted-foreground text-xs">
              {isDetectingLanguage ? (
                <Loader2Icon aria-hidden className="size-3.5 animate-spin" />
              ) : (
                <LanguagesIcon aria-hidden className="size-3.5" />
              )}
              {isDetectingLanguage
                ? t("inboxTranslation.composer.hintDetecting")
                : t("inboxTranslation.composer.hintUnknown")}
            </p>
          )}
          {replyToMessage && (
            <div className="mx-2.5 mb-1 flex items-start gap-2 rounded-lg border-primary bg-muted px-3 py-2 text-sm">
              {isPrivateReply ? (
                <LockIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
              ) : (
                <ReplyIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
              )}
              <span className="flex-1 truncate text-muted-foreground">
                {isPrivateReply && (
                  <span className="me-1 font-medium text-foreground">
                    {t("messages.privateReply")}:
                  </span>
                )}
                {replyToMessage.text || t("messages.facebookComment")}
              </span>
              <Button
                aria-label="Clear reply"
                className="size-4 shrink-0 p-0"
                onClick={() => setReplyToMessage(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-4" />
              </Button>
            </div>
          )}
          <div className="mb-1 w-full px-2.5 py-1">
            <Controller
              control={form.control}
              name="text"
              render={({ field }) => {
                const textarea = (
                  <Textarea
                    aria-label={t("actions.typeMessage")}
                    autoComplete="off"
                    className="h-16 resize-none border-0 px-1.5 py-1 shadow-none focus:ring-0 focus-visible:ring-0 dark:bg-neutral-900"
                    enterKeyHint={isTouchDevice ? "enter" : "send"}
                    placeholder={t("actions.messagePlaceholder")}
                    {...field}
                    onKeyDown={onKeyDown}
                    ref={textareaRef}
                  />
                )
                // No saved replies in a review thread (the "/" shortcut included).
                return conversation &&
                  conversationKindOfSource(conversation.sourceId) ===
                    "review" ? (
                  textarea
                ) : (
                  <QuickRepliesPopover
                    imageLimit={imageLimit}
                    inputValue={field.value ?? ""}
                    onSelect={applySavedReply}
                  >
                    {textarea}
                  </QuickRepliesPopover>
                )
              }}
            />
          </div>
          {composerTranslation.kind === "active" && (
            <ComposerTranslationPreview
              language={composerTranslation.language}
              onEdit={editPreview}
              onTranslate={translatePreview}
              preview={translationPreview}
            />
          )}
          {!isInstagramPostComment && (
            <div className="px-2">
              <FileUploadPreview ref={fileUploadRef} />
              {selectedMediaFiles.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {selectedMediaFiles.map((mediaFile) => (
                    <MediaFilePreview
                      key={mediaFile.id}
                      mediaFile={mediaFile}
                      onRemove={() => {
                        setSelectedMediaFiles((current) => {
                          const next = current.filter(
                            (f) => f.id !== mediaFile.id,
                          )
                          if (next.length > 0) {
                            form.setValue(
                              "mediaFileIds",
                              next.map((f) => f.id),
                              { shouldValidate: true },
                            )
                          } else {
                            form.resetField("mediaFileIds")
                          }
                          return next
                        })
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="scrollbar-hide flex w-full items-center gap-2 overflow-x-auto ps-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <InboxIcon channel={(channel ?? "webchat") as ChannelType} />
              {conversation && (
                <ComposerTargetLanguage
                  conversation={conversation}
                  onPreviewEnabledChange={setPreviewEnabled}
                  previewEnabled={previewEnabled}
                  state={composerTranslation}
                />
              )}
            </div>

            <div className="message-toolbar flex shrink-0 items-center gap-2">
              {!hasFiles && (
                <InputMenu
                  bypassThreadControlLock={bypassThreadControlLock}
                  contactInbox={sendInbox}
                  manualCapiSignal={manualCapiSignal}
                  onSelectSavedReply={applySavedReply}
                  setContent={setContent}
                  sourceId={conversation?.sourceId}
                />
              )}
              {!isInstagramPostComment && (
                <>
                  <Button
                    aria-label="Attach file"
                    className="px-2 py-1.5 [&_svg]:size-5"
                    disabled={selectedMediaFiles.length > 0}
                    onClick={onClickAttachment}
                    type="button"
                    variant="ghost"
                  >
                    <PaperclipIcon aria-hidden="true" />
                  </Button>
                  <MediaLibraryTrigger
                    multiple={true}
                    onSelect={(file) => {
                      setSelectedMediaFiles([file])
                      form.setValue("mediaFileIds", [file.id], {
                        shouldValidate: true,
                      })
                    }}
                    onSelectMultiple={(pickedFiles) => {
                      setSelectedMediaFiles(pickedFiles)
                      form.setValue(
                        "mediaFileIds",
                        pickedFiles.map((file) => file.id),
                        { shouldValidate: true },
                      )
                    }}
                    workspaceId={conversation?.workspaceId ?? ""}
                  >
                    <Button
                      aria-label={t("mediaLibrary.openMediaLibrary")}
                      className="px-2 py-1.5 [&_svg]:size-5"
                      disabled={Array.isArray(files) && files.length > 0}
                      type="button"
                      variant="ghost"
                    >
                      <ImageIcon aria-hidden="true" />
                    </Button>
                  </MediaLibraryTrigger>
                </>
              )}
              <Button
                aria-label="Send message"
                className="px-2 py-1.5 [&_svg]:size-5"
                disabled={
                  !form.formState.isValid ||
                  form.formState.isSubmitting ||
                  isSendLocked
                }
                type="submit"
                variant="ghost"
              >
                <SendHorizonalIcon
                  aria-hidden="true"
                  height="32px"
                  width="32px"
                />
              </Button>
            </div>
          </div>
        </form>
      </Form>
    </div>
  )
}
