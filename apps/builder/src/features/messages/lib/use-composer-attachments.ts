"use client"

import { createId } from "@chatbotx.io/utils"
import { useTranslations } from "next-intl"
import {
  type ClipboardEvent,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react"
import { toast } from "sonner"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { authClient } from "@/lib/auth/auth-client"
import {
  getComposerDraft,
  isComposerSessionEnded,
  useComposerDraftStore,
} from "../store/composer-draft-store"
import { filesOfClipboard, filesToAttachOnPaste } from "./clipboard-files"
import {
  type AddAttachmentsResult,
  addLibraryFiles,
  addLocalFiles,
  type ComposerBatchTarget,
  type ComposerDraft,
  type ComposerTarget,
  canAddAttachments,
  createComposerDraft,
  type LibraryAttachment,
  removeAttachment,
  setDraftText,
} from "./composer-draft"
import {
  BEGIN_SEND_STATUSES,
  type BeginSendResult,
  beginSend,
  discardRecovery,
  dropUnresolvedDestination,
  localFilesOf,
  resendRecovery,
  retryFailedUploads,
  setReplyDestination,
  splitDuplicateFiles,
} from "./composer-draft-send"
import { getComposerDraftStorage } from "./composer-draft-storage"
import {
  fileRefusalMessage,
  rulesRefusalMessage,
} from "./composer-refusal-message"
import {
  cancelAttachmentBatch,
  isDraftAwaitingRestore,
  onDraftRestoreChange,
  registerDraftReplyContext,
  registerDraftWorkspace,
  restoreComposerDraft,
} from "./use-attachment-upload-runner"

const EMPTY_DRAFT: ComposerDraft = createComposerDraft()

type UseComposerAttachmentsProps = {
  conversationId: string
  workspaceId: string
  /** What the agent is replying to, for the channel's rules. */
  target: ComposerTarget
  /** The conversation is a review thread: its replies are never split. */
  isReview: boolean
  /** The channel's name in the member's language, for the messages. */
  channelLabel: string
  /** `false` where the conversation takes no files (an Instagram post comment). */
  isEnabled: boolean
}

/**
 * Whether the conversation's composer must wait: its saved draft is read once
 * the session user is known, and until then nothing may be typed, picked or
 * attached (it would meet the saved content under a destination of its own).
 * It never waits forever: a session that ended up with no user, or a storage
 * that cannot be read, release it to memory-only editing.
 */
const useIsDraftRestoring = (conversationId: string | null): boolean => {
  const session = authClient.useSession()
  const isUserKnownOrPending =
    Boolean(session?.data?.user.id) || session?.isPending === true
  const isAwaiting = useSyncExternalStore(
    onDraftRestoreChange,
    () => conversationId !== null && isDraftAwaitingRestore(conversationId),
    () => false,
  )
  return isAwaiting && isUserKnownOrPending
}

/**
 * One conversation's files in the composer: add (paste, picker, File Manager),
 * remove, retry, cancel, send, and the draft read back from the browser. The
 * draft itself lives in `useComposerDraftStore`, so it survives switching
 * conversation; the runner (`use-attachment-upload-runner.ts`) does the uploads.
 */
export const useComposerAttachments = ({
  conversationId,
  workspaceId,
  target,
  isReview,
  channelLabel,
  isEnabled,
}: UseComposerAttachmentsProps) => {
  const t = useTranslations()
  const session = authClient.useSession()
  const userId = session?.data?.user.id ?? null
  const isRestoring = useIsDraftRestoring(conversationId)
  const draft = useComposerDraftStore(
    (state) => state.drafts[conversationId] ?? EMPTY_DRAFT,
  )
  const updateDraft = useComposerDraftStore((state) => state.updateDraft)
  const targetRef = useRef({ target, channelLabel })
  targetRef.current = { target, channelLabel }
  const isRestoringRef = useRef(isRestoring)
  isRestoringRef.current = isRestoring
  // Pastes are added one after another: a second paste waits for the first
  // one's duplicate check, so two copies of one picture are never both added.
  const addChain = useRef<Promise<void>>(Promise.resolve())

  // The draft saved by an earlier visit (or before a reload) comes back once.
  useEffect(() => {
    if (!workspaceId) {
      return
    }
    // Noted even before the user is known: the runner saves and uploads this
    // draft under its own workspace whichever one is open later.
    registerDraftWorkspace(conversationId, workspaceId)
    registerDraftReplyContext(conversationId, {
      channel: target.channel,
      isReview,
    })
    if (userId) {
      restoreComposerDraft({ userId, workspaceId, conversationId })
    }
  }, [conversationId, isReview, target.channel, userId, workspaceId])

  const report = useCallback(
    (result: AddAttachmentsResult, duplicates: number) => {
      const { channelLabel: label } = targetRef.current
      for (const refusal of result.refused) {
        const message = fileRefusalMessage(refusal, label)
        toast.error(t(message.key, message.values))
      }
      if (result.leftOut > 0) {
        toast.warning(
          t("messages.attachments.leftOut", {
            count: result.leftOut,
            channel: label,
          }),
        )
      }
      if (duplicates > 0) {
        toast.info(
          t("messages.attachments.duplicateSkipped", { count: duplicates }),
        )
      }
    },
    [t],
  )

  /** Adds files of this browser; pastes and picks queue behind each other. */
  const addFiles = useCallback(
    (files: readonly File[]): Promise<void> => {
      // A sign-out while the files are checked drops them: they are the old
      // account's. Noted now, not when the queue reaches this paste.
      const storage = getComposerDraftStorage()
      const askedIn = storage.clearGeneration()
      const run = async () => {
        if (isComposerSessionEnded() || isRestoringRef.current) {
          return
        }
        const before = getComposerDraft(conversationId)
        if (!canAddAttachments(before)) {
          toast.info(t("messages.attachments.waitForSend"))
          return
        }
        const { unique, duplicates } = await splitDuplicateFiles(
          localFilesOf(before),
          files,
        )
        if (storage.clearGeneration() !== askedIn) {
          return
        }
        // Read again after the wait: nothing may happen between this read and
        // the write below.
        const latest = getComposerDraft(conversationId)
        const result = addLocalFiles(latest, unique, targetRef.current.target)
        if (result.draft !== latest) {
          useComposerDraftStore
            .getState()
            .setDraft(conversationId, result.draft)
        }
        report(result, duplicates.length)
      }
      addChain.current = addChain.current.then(run, run)
      return addChain.current
    },
    [conversationId, report, t],
  )

  /**
   * Adds File Manager picks, or (`shouldReplace`, a saved reply with images)
   * replaces the tray with them. A replace is always written: it differs from
   * the draft it started from even when the tray ends up the same.
   */
  const addLibrary = useCallback(
    (
      items: readonly Omit<LibraryAttachment, "kind">[],
      shouldReplace = false,
    ) => {
      if (isRestoringRef.current) {
        return
      }
      const latest = getComposerDraft(conversationId)
      if (!canAddAttachments(latest)) {
        toast.info(t("messages.attachments.waitForSend"))
        return
      }
      const result = addLibraryFiles(
        shouldReplace ? { ...latest, attachments: [] } : latest,
        items,
        targetRef.current.target,
      )
      if (shouldReplace || result.draft !== latest) {
        useComposerDraftStore.getState().setDraft(conversationId, result.draft)
      }
      report(result, 0)
    },
    [conversationId, report, t],
  )

  /**
   * Whether the saved reply's images would drop files of this browser that
   * are not uploaded: the caller asks first (the files cannot be recovered).
   */
  const wouldLoseLocalFiles = useCallback(
    (): boolean =>
      (
        useComposerDraftStore.getState().drafts[conversationId]?.attachments ??
        []
      ).some((attachment) => attachment.kind === "local"),
    [conversationId],
  )

  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      if (!isEnabled) {
        return
      }
      const files = filesToAttachOnPaste({
        files: filesOfClipboard(event.clipboardData),
        text: event.clipboardData.getData("text/plain"),
      })
      if (files.length > 0) {
        event.preventDefault()
        addFiles(files)
      }
    },
    [addFiles, isEnabled],
  )

  const remove = useCallback(
    (id: string) =>
      updateDraft(conversationId, (current) => removeAttachment(current, id)),
    [conversationId, updateDraft],
  )

  const retryFailed = useCallback(
    () =>
      updateDraft(conversationId, (current) =>
        current.batch
          ? retryFailedUploads(current, current.batch.batchId)
          : current,
      ),
    [conversationId, updateDraft],
  )

  const cancel = useCallback(
    () => cancelAttachmentBatch(conversationId),
    [conversationId],
  )

  const syncText = useCallback(
    (text: string) =>
      updateDraft(conversationId, (current) =>
        current.text === text ? current : setDraftText(current, text),
      ),
    [conversationId, updateDraft],
  )

  /** Shows a refusal, or puts a started batch in the draft; `true` when started. */
  const applySendResult = useCallback(
    (result: BeginSendResult): boolean => {
      if (result.status === BEGIN_SEND_STATUSES.refused) {
        const message = rulesRefusalMessage(
          result.refusal,
          targetRef.current.channelLabel,
        )
        toast.error(t(message.key, message.values))
        return false
      }
      if (result.status !== BEGIN_SEND_STATUSES.started) {
        return false
      }
      useComposerDraftStore.getState().setDraft(conversationId, result.draft)
      return true
    },
    [conversationId, t],
  )

  /**
   * Starts the send of the text and files in the box and moves them into a
   * batch. `false` when nothing started (a refusal was shown, or there is no
   * file: a text-only message does not use the batch).
   */
  const send = useCallback(
    (batchTarget: ComposerBatchTarget): boolean => {
      const result = beginSend(
        getComposerDraft(conversationId),
        createId(),
        batchTarget,
      )
      return applySendResult(result)
    },
    [applySendResult, conversationId],
  )

  const discardRecoveredMessage = useCallback(
    () => updateDraft(conversationId, discardRecovery),
    [conversationId, updateDraft],
  )

  const sendRecoveredMessage = useCallback((): void => {
    applySendResult(
      resendRecovery(getComposerDraft(conversationId), createId()),
    )
  }, [applySendResult, conversationId])

  /**
   * The stored reply destination cannot be put on the chip: the unsent
   * content is dropped with it.
   */
  const dropUnresolved = useCallback(
    () => updateDraft(conversationId, dropUnresolvedDestination),
    [conversationId, updateDraft],
  )

  return {
    draft,
    isRestoring,
    addFiles,
    addLibrary,
    wouldLoseLocalFiles,
    onPaste,
    remove,
    retryFailed,
    cancel,
    syncText,
    send,
    discardRecoveredMessage,
    sendRecoveredMessage,
    dropUnresolved,
  }
}

/**
 * Changes the reply chip and the conversation's stored destination together:
 * the agent picks a comment (`isPrivate` for a private reply) or clears it
 * (`null`). The chip itself lives in the chat store; the draft keeps what it
 * pointed at, so it comes back after a reload or a visit to another thread.
 */
export const useReplyChip = (conversationId: string | null) => {
  const setReplyToMessage = useChatStore((state) => state.setReplyToMessage)
  const updateDraft = useComposerDraftStore((state) => state.updateDraft)
  const isRestoring = useIsDraftRestoring(conversationId)
  return useCallback(
    (message: Parameters<typeof setReplyToMessage>[0], isPrivate = false) => {
      // The saved destination is not back yet: a pick now would be replaced by
      // it (or send the saved text under this one).
      if (isRestoring) {
        return
      }
      setReplyToMessage(message, isPrivate)
      if (!conversationId) {
        return
      }
      updateDraft(conversationId, (current) =>
        setReplyDestination(
          current,
          message
            ? {
                replyToMessageId: message.id,
                replyToMessageCreatedAt: message.createdAt,
                isPrivateReply: isPrivate,
              }
            : null,
        ),
      )
    },
    [conversationId, isRestoring, setReplyToMessage, updateDraft],
  )
}
