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
import { flushSync } from "react-dom"
import { Controller, useWatch } from "react-hook-form"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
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
import type { TextRange } from "@/features/saved-replies/slash-menu"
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
  COMPOSER_PHASES,
  type ComposerBatchTarget,
} from "../lib/composer-draft"
import { uploadProgress } from "../lib/composer-draft-send"
import { createOptimisticOutgoingMessage } from "../lib/optimistic-message"
import {
  discardHeldSends,
  enqueueSend,
  isSendQueueLocked,
  resumeSendQueue,
} from "../lib/send-queue"
import {
  useComposerAttachments,
  useReplyChip,
} from "../lib/use-composer-attachments"
import { createMessageWithRoutingBypassRequest } from "../schema/mutation"
import {
  getComposerDraft,
  useIsComposerSessionEnded,
} from "../store/composer-draft-store"
import { ComposerAttachmentTray } from "./composer-attachment-tray"
import { ComposerRecoveryNotice } from "./composer-recovery-notice"
import { ComposerTagGrid } from "./composer-tag-grid"
import { InputMenu, SendFlowDialogTrigger } from "./input-menu"
import { SendQueueNotice } from "./send-queue-notice"
import { ThreadControlLockedComposer } from "./thread-control-locked-composer"

/** Without a `range` the reply replaces the whole draft. */
type SavedReplyInsert = { savedReply: SavedReplyResource; range?: TextRange }

type MediaLibraryFile = ListFilesResponse["data"][number]

/**
 * The Inbox composer. Keyed by conversation, so what the agent typed and
 * picked for one customer never follows them to another: each conversation
 * keeps its own draft (`useComposerDraftStore`).
 */
export const MessageInput = () => {
  const activeConversationId = useChatStore(
    (state) => state.activeConversationId,
  )
  return activeConversationId ? (
    <MessageComposer
      conversationId={activeConversationId}
      key={activeConversationId}
    />
  ) : null
}

const MessageComposer = ({ conversationId }: { conversationId: string }) => {
  const t = useTranslations()
  const session = authClient.useSession()

  const isTouchDevice = useIsTouchDevice()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const filePickerRef = useRef<HTMLInputElement>(null)
  const [pendingSavedReply, setPendingSavedReply] =
    useState<SavedReplyInsert | null>(null)

  const {
    appendMessage,
    markMessagesDeleted,
    updateConversationViaMessage,
    conversations,
    replyToMessage,
    setReplyToMessage,
    isPrivateReply,
    messages,
    messagesConversationId,
    messagesLoadFailedConversationId,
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
  // What a send replies to: the picked message, else the last contact comment.
  const replyTarget = replyToMessage ?? lastContactComment

  // Memoize active conversation to prevent unnecessary re-renders
  const conversation = useMemo(
    () => conversations.find((c) => c.id === conversationId) ?? null,
    [conversations, conversationId],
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
    hasReplyTarget: Boolean(replyTarget),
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

  const isInstagramPostComment =
    channel === "instagram" &&
    conversationKindOfSource(conversation?.sourceId) === "comment"
  const isReviewThread =
    conversationKindOfSource(conversation?.sourceId) === "review"
  const composerAttachments = useComposerAttachments({
    conversationId,
    workspaceId: conversation?.workspaceId ?? "",
    target: { channel: channelType ?? "webchat", kind: replyKind },
    isReview: isReviewThread,
    channelLabel,
    isEnabled: !isInstagramPostComment,
  })
  const { draft, isRestoring } = composerAttachments
  const pickReply = useReplyChip(conversationId)
  // A message with files is in the slot (uploading, or handed to the queue):
  // nothing can be sent or added until its parts are answered, so a later
  // message never overtakes, outlives or skips a failed or unconfirmed part.
  const isBatchActive = draft.phase !== COMPOSER_PHASES.editing
  // Only the upload is shown in the tray. Once the parts are in the send queue
  // the thread bubbles carry the state and Send only shows that it waits.
  const isUploading = draft.phase === COMPOSER_PHASES.uploading
  // A clear ended this tab's composer session (sign-out): it sends and adds
  // nothing, so nothing can be left waiting for work that no longer runs.
  const isSessionEnded = useIsComposerSessionEnded()
  const hasFiles = draft.attachments.length > 0

  // The conversation's draft remembers what the reply chip pointed at. Once
  // this conversation's messages are loaded the chip is put back from it (a
  // reload, a visit to another thread, content given back after a cancel), also
  // over the thread's own pick of the latest comment. Until then Send waits, so
  // it can never go out as a public reply. A destination that cannot be put
  // back is dropped with the unsent content that went with it.
  const { replyDestination } = draft
  const { dropUnresolved } = composerAttachments
  const isDestinationOnChip =
    replyDestination === null ||
    (replyToMessage?.id === replyDestination.replyToMessageId &&
      isPrivateReply === (replyDestination.isPrivateReply === true))
  // The destination stays (Send is off) while a batch runs or a recovery
  // waits, and is dropped once the slot is free.
  const isDropBlocked = isBatchActive || draft.recovery !== null
  const isThreadLoaded = messagesConversationId === conversationId
  const hasThreadFailed = messagesLoadFailedConversationId === conversationId
  useEffect(() => {
    if (!replyDestination || isDestinationOnChip) {
      return
    }
    if (!isThreadLoaded) {
      if (hasThreadFailed && !isDropBlocked) {
        dropUnresolved()
      }
      return
    }
    const repliedTo = messages.find(
      (message) => message.id === replyDestination.replyToMessageId,
    )
    if (repliedTo) {
      setReplyToMessage(repliedTo, replyDestination.isPrivateReply === true)
    } else if (!isDropBlocked) {
      dropUnresolved()
    }
  }, [
    dropUnresolved,
    hasThreadFailed,
    isDestinationOnChip,
    isDropBlocked,
    isThreadLoaded,
    messages,
    replyDestination,
    setReplyToMessage,
  ])

  // The agent dismissed the standby lock (stored routing state may be stale):
  // the next send bypasses the worker's thread-control gate.
  const [routingLockDismissed, setRoutingLockDismissed] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on conversation switch
  useEffect(() => {
    setRoutingLockDismissed(false)
  }, [conversationId])
  const isThreadLocked = Boolean(threadControl?.isLocked)
  // BizAI (Meta AI) standby on an inline-reply channel (Messenger): once the
  // agent reveals the composer, a reply goes out tagged HUMAN_AGENT (no
  // handover take). Drives the highlighted notice + the send-gate bypass.
  const takeOverOnSend = Boolean(threadControl?.inlineReplyTakesOver)

  // What was typed here before (switching away and back): the draft's text.
  const defaultValues = useMemo(
    () => ({
      text: getComposerDraft(conversationId).text,
      files: [],
      mediaFileIds: undefined,
      replyToMessageId: undefined,
      replyToMessageCreatedAt: undefined,
      isPrivateReply: undefined,
    }),
    [conversationId],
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
  // The text box and the conversation's draft hold the same text: typing goes
  // to the draft (kept per conversation), and text the composer gives back
  // (a cancelled or refused send) comes into the box.
  const lastPushedText = useRef(draftText ?? "")
  const { syncText } = composerAttachments
  useEffect(() => {
    lastPushedText.current = draftText ?? ""
    syncText(draftText ?? "")
  }, [draftText, syncText])
  useEffect(() => {
    const stored = draft.text
    if (stored === lastPushedText.current) {
      return
    }
    if (stored !== (form.getValues("text") ?? "")) {
      form.setValue("text", stored, { shouldValidate: true })
    }
  }, [draft.text, form])
  const {
    workspaceEnabled,
    conversationEnabled,
    language: conversationLanguage,
    workspaceLanguage,
  } = conversationTranslation
  const translationInput = useMemo(
    () => ({
      workspaceEnabled,
      conversationEnabled,
      language: conversationLanguage,
      workspaceLanguage,
    }),
    [
      workspaceEnabled,
      conversationEnabled,
      conversationLanguage,
      workspaceLanguage,
    ],
  )
  const composerTranslation = resolveComposerTranslation({
    ...translationInput,
    isCommentOrPrivateReply: Boolean(replyTarget),
    hasFiles: hasFiles || draft.batch !== null,
  })
  const translatesSend = willTranslateSend(composerTranslation)
  // Text sent together with files is never translated. When the same text
  // would have been translated without the files, sending it would put the
  // untranslated text in front of the customer, so that send is refused.
  // Judged for the target actually sent: the live reply target for Send, the
  // saved one for Send again (a comment or private reply is never translated).
  // True after telling the agent.
  const refuseTextWithFiles = useCallback(
    (text: string, replyToMessageId: string | undefined): boolean => {
      const isTranslatedWithoutFiles = willTranslateSend(
        resolveComposerTranslation({
          ...translationInput,
          isCommentOrPrivateReply: replyToMessageId != null,
          hasFiles: false,
        }),
      )
      if (!isTranslatedWithoutFiles || text.trim() === "") {
        return false
      }
      toast.error(t("messages.attachments.translationTextWithFiles"))
      return true
    },
    [translationInput, t],
  )
  const sendRecoveredMessage = () => {
    const { recovery } = draft
    if (
      recovery &&
      refuseTextWithFiles(
        recovery.text,
        recovery.target.fields.replyToMessageId,
      )
    ) {
      return
    }
    composerAttachments.sendRecoveredMessage()
  }
  const [previewEnabled, setPreviewEnabled] = useTranslationPreviewPreference()
  const {
    preview: translationPreview,
    translate: translatePreview,
    edit: editPreview,
    reset: resetPreview,
  } = useTranslationPreview({
    conversationId,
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
      if (!element || isRestoring) {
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
    [form, isRestoring],
  )

  // Puts a saved reply in the composer: its text replaces the draft's, or only
  // the "/shortcut" typed for it when the slash menu gives its range, and its
  // images replace the files in the tray. Images the conversation can't send
  // are dropped up front, with a toast saying why. A text-only saved reply
  // leaves the tray alone.
  const commitSavedReply = useCallback(
    ({ savedReply, range }: SavedReplyInsert) => {
      const current = form.getValues("text") ?? ""
      const before = range ? current.slice(0, range.start) : ""
      const after = range ? current.slice(range.end) : ""
      // Flushed so the caret can be put right after the inserted text.
      flushSync(() => setContent(`${before}${savedReply.text}${after}`))
      if (range) {
        const caret = before.length + savedReply.text.length
        textareaRef.current?.focus()
        textareaRef.current?.setSelectionRange(caret, caret)
      }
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

      composerAttachments.addLibrary(
        keptImages.map((image) => ({
          id: image.mediaLibraryFileId,
          url: image.url,
          mimeType: image.mimeType,
          name: image.name,
          size: image.size,
        })),
        true,
      )
    },
    [
      channelType,
      composerAttachments,
      form,
      imageLimit,
      imageLimitMessage,
      replyKind,
      setContent,
      t,
    ],
  )

  // Files of this browser that are not uploaded cannot be brought back, so
  // replacing them with a saved reply's images is confirmed first.
  const applySavedReply = useCallback(
    (savedReply: SavedReplyResource, range?: TextRange) => {
      if (
        savedReply.images.length > 0 &&
        composerAttachments.wouldLoseLocalFiles()
      ) {
        setPendingSavedReply({ savedReply, range })
        return
      }
      commitSavedReply({ savedReply, range })
    },
    [commitSavedReply, composerAttachments],
  )

  const addLibraryPicks = useCallback(
    (files: readonly MediaLibraryFile[]) =>
      composerAttachments.addLibrary(
        files.map((file) => ({
          id: file.id,
          url: file.url,
          mimeType: file.mimeType,
          name: file.name,
          size: file.size,
        })),
      ),
    [composerAttachments],
  )

  const onClickAttachment = useCallback(() => {
    filePickerRef.current?.click()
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

      const optimisticMessage = createOptimisticOutgoingMessage({
        id: createId(),
        text: input.text,
        clientId: input.clientId,
        workspaceId: conversation?.workspaceId ?? "",
        conversationId: conversation?.id ?? "",
        senderId: session?.data?.user.id ?? null,
      })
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

  const sendQueue = sendQueues[conversationId]
  // Messages are held behind a failed (or unconfirmed) one: sending more would
  // only pile on, so the composer waits for the person's decision.
  const isSendLocked = sendQueue ? isSendQueueLocked(sendQueue) : false
  // Files are uploading or a second batch would start, or a message waits for
  // the agent's Discard / Send again: Send waits so the messages keep their
  // order.
  const isSendBlocked =
    isSessionEnded ||
    isRestoring ||
    isSendLocked ||
    isBatchActive ||
    draft.recovery !== null ||
    !isDestinationOnChip

  // A message with files: the text and files move into a batch that remembers
  // where it goes (reply target, private reply, routing bypass), is checked
  // against the channel's rules, and is uploaded and sent by the runner.
  const sendWithFiles = useCallback(() => {
    // No part names an inbox: the server resolves the conversation's contact
    // inbox for every part, as it does for text (Contact and ContactInbox are
    // 1:1).
    const fields: ComposerBatchTarget["fields"] = {
      replyToMessageId: replyTarget?.id,
      replyToMessageCreatedAt: replyTarget?.createdAt ?? undefined,
      isPrivateReply: replyToMessage ? isPrivateReply : undefined,
      bypassThreadControlLock,
    }
    const text = form.getValues("text") ?? ""
    // The text and the shape of the send are checked now, not after the upload.
    const shape = createMessageWithRoutingBypassRequest.safeParse({
      ...fields,
      text: text.trim() === "" ? undefined : text,
      attachments: draft.attachments.map(() => ({ mediaFileId: "1" })),
    })
    if (!shape.success) {
      toast.error(t("messages.attachments.textInvalid"))
      return
    }
    composerAttachments.syncText(text)
    const isStarted = composerAttachments.send({
      channel: channelType ?? "webchat",
      kind: replyKind,
      isReview: isReviewThread,
      fields,
    })
    if (isStarted) {
      pickReply(null)
      resetPreview()
      textareaRef.current?.focus()
    }
  }, [
    bypassThreadControlLock,
    channelType,
    composerAttachments,
    draft.attachments,
    form,
    isPrivateReply,
    isReviewThread,
    replyKind,
    replyTarget,
    replyToMessage,
    pickReply,
    resetPreview,
    t,
  ])

  const sendMessage = useCallback(async () => {
    if (isSendBlocked) {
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
    if (hasFiles) {
      // Refused before anything is uploaded or queued: text and files stay.
      if (refuseTextWithFiles(form.getValues("text") ?? "", replyTarget?.id)) {
        return
      }
      sendWithFiles()
      return
    }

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
    pickReply(null)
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
    conversation,
    form,
    hasFiles,
    isPrivateReply,
    isSendBlocked,
    refuseTextWithFiles,
    replyTarget,
    replyToMessage,
    pickReply,
    sendWithFiles,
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

  // The files of the message. While one is uploading it stays above every
  // notice that replaces the composer, with its Cancel. Once its parts are in
  // the send queue the tray is gone and the thread bubbles carry the state.
  const attachmentTray = (
    <ComposerAttachmentTray
      draft={draft}
      onCancel={composerAttachments.cancel}
      onRemove={composerAttachments.remove}
      onRetryFile={composerAttachments.retryFailed}
    />
  )
  const batchTray = isUploading ? attachmentTray : null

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
        {batchTray}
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
        {batchTray}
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
        {batchTray}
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
        {batchTray}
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
        {batchTray}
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

  // Send waits while this conversation's files upload, and says so to screen
  // readers ("Uploading 2 of 3").
  const sendButtonLabel = isUploading
    ? t("messages.attachments.uploadingProgress", uploadProgress(draft))
    : "Send message"
  const isSendDisabled =
    isSendBlocked ||
    !(hasFiles || (form.formState.isValid && !form.formState.isSubmitting))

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
          {sendQueue && isSendLocked && (
            <SendQueueNotice
              heldCount={sendQueue.waiting.length}
              onContinue={() =>
                updateSendQueue(conversationId, (queue) =>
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
                updateSendQueue(conversationId, discardHeldSends)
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
                onClick={() => pickReply(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-4" />
              </Button>
            </div>
          )}
          {draft.recovery && (
            <ComposerRecoveryNotice
              onDiscard={composerAttachments.discardRecoveredMessage}
              onSendAgain={sendRecoveredMessage}
              recovery={draft.recovery}
            />
          )}
          {attachmentTray}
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
                    disabled={isRestoring}
                    enterKeyHint={isTouchDevice ? "enter" : "send"}
                    placeholder={t("actions.messagePlaceholder")}
                    {...field}
                    onKeyDown={onKeyDown}
                    onPaste={composerAttachments.onPaste}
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
                  <input
                    accept="*/*"
                    aria-hidden="true"
                    className="hidden"
                    multiple
                    onChange={(event) => {
                      const picked = Array.from(event.target.files ?? [])
                      // Reset so picking the same file again still fires.
                      event.target.value = ""
                      composerAttachments.addFiles(picked)
                    }}
                    ref={filePickerRef}
                    tabIndex={-1}
                    type="file"
                  />
                  <Button
                    aria-label="Attach file"
                    className="px-2 py-1.5 [&_svg]:size-5"
                    disabled={isBatchActive || isSessionEnded || isRestoring}
                    onClick={onClickAttachment}
                    type="button"
                    variant="ghost"
                  >
                    <PaperclipIcon aria-hidden="true" />
                  </Button>
                  <MediaLibraryTrigger
                    multiple={true}
                    onSelect={(file) => addLibraryPicks([file])}
                    onSelectMultiple={addLibraryPicks}
                    workspaceId={conversation?.workspaceId ?? ""}
                  >
                    <Button
                      aria-label={t("mediaLibrary.openMediaLibrary")}
                      className="px-2 py-1.5 [&_svg]:size-5"
                      disabled={isBatchActive || isSessionEnded || isRestoring}
                      type="button"
                      variant="ghost"
                    >
                      <ImageIcon aria-hidden="true" />
                    </Button>
                  </MediaLibraryTrigger>
                </>
              )}
              <Button
                aria-label={sendButtonLabel}
                className="px-2 py-1.5 [&_svg]:size-5"
                disabled={isSendDisabled}
                type="submit"
                variant="ghost"
              >
                {isBatchActive ? (
                  <Loader2Icon aria-hidden className="animate-spin" />
                ) : (
                  <SendHorizonalIcon
                    aria-hidden="true"
                    height="32px"
                    width="32px"
                  />
                )}
              </Button>
            </div>
          </div>
        </form>
      </Form>
      <ConfirmDialog
        confirmLabel={t("messages.attachments.replaceFiles.confirm")}
        description={t("messages.attachments.replaceFiles.description")}
        destructive
        onConfirm={() => {
          if (pendingSavedReply) {
            commitSavedReply(pendingSavedReply)
          }
          setPendingSavedReply(null)
        }}
        onOpenChange={(open) => {
          if (!open) {
            setPendingSavedReply(null)
          }
        }}
        open={pendingSavedReply !== null}
        title={t("messages.attachments.replaceFiles.title")}
      />
    </div>
  )
}
