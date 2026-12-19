"use client"

import { createId } from "@chatbotx.io/utils"
import { ORPCError } from "@orpc/client"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { toast } from "sonner"
import { useChatStore } from "@/features/chat/store/chat-store-provider"
import { authClient } from "@/lib/auth/auth-client"
import { client } from "@/lib/orpc/orpc"
import {
  putFileWithProgress,
  UploadAbortedError,
} from "@/lib/upload/put-file-with-progress"
import type { CreateMessageWithRoutingBypassRequest } from "../schema/mutation"
import { createMessageWithRoutingBypassRequest } from "../schema/mutation"
import {
  isComposerSessionEnded,
  onComposerSessionEnded,
  useComposerDraftStore,
  useIsComposerSessionEnded,
} from "../store/composer-draft-store"
import {
  BATCH_ACTIONS,
  BATCH_PART_FAILURES,
  type BatchPartFailure,
  buildPartInput,
  nextBatchAction,
  type PartTrack,
} from "./attachment-batch"
import {
  COMPOSER_PHASES,
  type ComposerBatch,
  type ComposerDraft,
  type ComposerSendTarget,
  createComposerDraft,
  type LocalAttachment,
  UPLOAD_FAILURES,
} from "./composer-draft"
import {
  cancelBatch,
  confirmPart,
  isBatchUploaded,
  markHandedOff,
  markUploaded,
  markUploadFailed,
  markUploadProgress,
  markUploadStarted,
  mergeRestoredDraft,
  nextUploads,
  releaseBatch,
  reuploadExpired,
} from "./composer-draft-send"
import {
  type DraftIdentity,
  draftFromRecord,
  getComposerDraftStorage,
  recordFromDraft,
  SAVE_RESULTS,
  type SaveResult,
} from "./composer-draft-storage"
import { uploadInvalidMessage } from "./composer-refusal-message"
import { createOptimisticOutgoingMessage } from "./optimistic-message"
import {
  dropUnsentSend,
  enqueueSend,
  type QueuedSend,
  resumeSendQueue,
  type SendQueue,
  takeWaitingSends,
} from "./send-queue"

type QueueEdit = (
  queue: SendQueue<CreateMessageWithRoutingBypassRequest>,
) => SendQueue<CreateMessageWithRoutingBypassRequest>

const HTTP_CLIENT_ERROR_MIN = 400
const HTTP_SERVER_ERROR_MIN = 500

/** How long a change waits before it is written to the browser's storage. */
const SAVE_DEBOUNCE_MS = 400

// What outlives one mount of the runner (React StrictMode mounts it twice, and
// the pane can unmount while an upload is running), kept at module level.
/** Uploads in progress, by the id of the file in the tray. */
const controllers = new Map<string, AbortController>()
/** The parts handed to the send queue, by batch id; `undefined` for a part already confirmed. */
const trackedParts = new Map<string, (PartTrack | undefined)[]>()
const handingOff = new Set<string>()
/** Conversations whose draft was read back from the browser's storage. */
const restoredConversations = new Set<string>()
/** Conversations whose saved draft is being read right now. */
const restoringConversations = new Set<string>()
/**
 * The workspace each conversation's draft belongs to, noted by the composer that
 * opened it. Drafts are keyed by conversation id only, so a runner never reads
 * "the current workspace" for a draft: after switching workspace, a late read,
 * upload or save still goes to the workspace the draft was made in.
 */
const draftWorkspaces = new Map<string, string>()
/**
 * Conversations with a change that was not written because the saved draft was
 * not read yet (or the user not known): written once both are, since the draft
 * itself may never change again to trigger another save.
 */
const dirtyConversations = new Set<string>()
/**
 * The runner that owns each batch, by batch id: the first one to act on it. The
 * drafts are shared by every mounted runner, but a send queue belongs to one
 * runner's chat store, so only the owner may read "no queue" as "accepted" or
 * "discarded", hand the parts over, or release the batch when it unmounts.
 */
const batchOwners = new Map<string, string>()
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** The files already uploaded again after a `notUploaded` answer, by batch id: once per file. */
const reuploadedFiles = new Map<string, Set<string>>()

/** The session ended (sign-out here, or a clear learned from another tab): nothing of the account keeps running or waiting. */
onComposerSessionEnded(() => {
  for (const controller of controllers.values()) {
    controller.abort()
  }
  controllers.clear()
  for (const timer of saveTimers.values()) {
    clearTimeout(timer)
  }
  saveTimers.clear()
  trackedParts.clear()
  reuploadedFiles.clear()
  restoredConversations.clear()
  restoringConversations.clear()
  dirtyConversations.clear()
  draftWorkspaces.clear()
  draftReplyContexts.clear()
  batchOwners.clear()
  notifyRestoreListeners()
})

/** Whether `runnerId` owns the batch, taking it when nobody does yet. */
const claimBatch = (batchId: string, runnerId: string): boolean => {
  const owner = batchOwners.get(batchId)
  if (owner === undefined) {
    batchOwners.set(batchId, runnerId)
    return true
  }
  return owner === runnerId
}

/** Runners and composers waiting for a conversation's saved draft to be read (see `markDraftRestored`). */
const restoreListeners = new Set<() => void>()

const notifyRestoreListeners = (): void => {
  for (const listener of restoreListeners) {
    listener()
  }
}

/** Runs `listener` when a conversation's saved draft was read or a composer registered its workspace. Returns the way to stop. */
export const onDraftRestoreChange = (listener: () => void): (() => void) => {
  restoreListeners.add(listener)
  return () => {
    restoreListeners.delete(listener)
  }
}

/** `saveNow` did not write: nothing to save, no user, or the saved draft is not read yet. */
const SAVE_SKIPPED = "skipped"

/**
 * The channel and review flag of each conversation's open composer: what a
 * saved draft needs to wait with its own target when it cannot merge.
 */
const draftReplyContexts = new Map<
  string,
  { channel: ComposerSendTarget["channel"]; isReview: boolean }
>()

export const registerDraftReplyContext = (
  conversationId: string,
  context: { channel: ComposerSendTarget["channel"]; isReview: boolean },
): void => {
  draftReplyContexts.set(conversationId, context)
}

/** The composer of a conversation notes the workspace its draft belongs to. */
export const registerDraftWorkspace = (
  conversationId: string,
  workspaceId: string,
): void => {
  if (isComposerSessionEnded()) {
    return
  }
  if (draftWorkspaces.get(conversationId) !== workspaceId) {
    draftWorkspaces.set(conversationId, workspaceId)
    notifyRestoreListeners()
  }
}

/** The composer read this conversation's saved draft: from now on changes are saved. */
export const markDraftRestored = (conversationId: string): void => {
  restoredConversations.add(conversationId)
  notifyRestoreListeners()
}

/**
 * The composer opened this conversation and its saved draft is not read yet
 * (it is read once the session user is known). Until then the draft must not
 * be edited: what is typed or picked now would meet the saved content under a
 * destination of its own.
 */
export const isDraftAwaitingRestore = (conversationId: string): boolean =>
  draftWorkspaces.has(conversationId) &&
  !restoredConversations.has(conversationId)

/**
 * Reads the saved draft of a conversation once and merges it into the store.
 * Started by the composer that opens the conversation and by the runner for any
 * conversation with work in the store: the runner outlives the composer, so a
 * Send or a change never waits for a composer that is gone. The read must not
 * outlive a sign-out.
 */
export const restoreComposerDraft = (identity: DraftIdentity): void => {
  if (isComposerSessionEnded()) {
    return
  }
  const { conversationId } = identity
  registerDraftWorkspace(conversationId, identity.workspaceId)
  if (
    restoredConversations.has(conversationId) ||
    restoringConversations.has(conversationId)
  ) {
    return
  }
  restoringConversations.add(conversationId)
  const storage = getComposerDraftStorage()
  const askedIn = storage.clearGeneration()
  storage
    .load(identity)
    .then((record) => {
      if (
        storage.clearGeneration() !== askedIn ||
        restoredConversations.has(conversationId)
      ) {
        return
      }
      markDraftRestored(conversationId)
      if (!record) {
        return
      }
      const restored = draftFromRecord(record)
      const { drafts, setDraft } = useComposerDraftStore.getState()
      const current = drafts[conversationId] ?? createComposerDraft()
      // A restored draft is always at rest (never a running batch), so what
      // is happening now (phase, batch) stays and only the content merges:
      // a send started before the read finished is not overwritten. The
      // composer that typed meanwhile registered its channel; a draft in the
      // store always has one.
      const context = draftReplyContexts.get(conversationId)
      setDraft(
        conversationId,
        mergeRestoredDraft(
          current,
          restored,
          context?.channel ?? "webchat",
          context?.isReview ?? false,
        ),
      )
    })
    .catch(() => {
      if (storage.clearGeneration() === askedIn) {
        markDraftRestored(conversationId)
      }
    })
    .finally(() => {
      restoringConversations.delete(conversationId)
    })
}

/** Stops the uploads of these files of the tray (cancel, or leaving the Inbox). */
const abortUploads = (attachmentIds: readonly string[]): void => {
  for (const id of attachmentIds) {
    controllers.get(id)?.abort()
    controllers.delete(id)
  }
}

const batchAttachmentIds = (draft: ComposerDraft): string[] =>
  draft.batch?.attachments.map((attachment) => attachment.id) ?? []

/** The agent cancels while the files upload: they and the text go back to the box. */
export const cancelAttachmentBatch = (conversationId: string): void => {
  const { drafts, updateDraft } = useComposerDraftStore.getState()
  const draft = drafts[conversationId]
  if (draft?.phase !== COMPOSER_PHASES.uploading) {
    return
  }
  abortUploads(batchAttachmentIds(draft))
  updateDraft(conversationId, cancelBatch)
}

const patchTrack = (
  batchId: string,
  clientId: string,
  patch: Partial<PartTrack>,
): void => {
  const list = trackedParts.get(batchId)
  if (!list) {
    return
  }
  trackedParts.set(
    batchId,
    list.map((track) =>
      track?.clientId === clientId ? { ...track, ...patch } : track,
    ),
  )
}

/**
 * The agent leaves the Inbox: uploads stop and what was not sent goes back to
 * the draft, which is saved. A message already handed to the send queue may
 * have reached the customer: it comes back as a message to confirm. Only the
 * batches this runner owns.
 */
const leaveInbox = (runnerId: string): string[] => {
  const { drafts, updateDraft } = useComposerDraftStore.getState()
  const changed: string[] = []
  for (const [conversationId, draft] of Object.entries(drafts)) {
    const batch = draft.batch
    // Another runner's batch is that runner's to release.
    if (!batch || batchOwners.get(batch.batchId) !== runnerId) {
      continue
    }
    batchOwners.delete(batch.batchId)
    changed.push(conversationId)
    abortUploads(batchAttachmentIds(draft))
    trackedParts.delete(batch.batchId)
    updateDraft(conversationId, (current) =>
      releaseBatch(
        current,
        batch.batchId,
        current.phase === COMPOSER_PHASES.sending ? batch.confirmedParts : 0,
        { mayHaveBeenSent: current.phase === COMPOSER_PHASES.sending },
      ),
    )
  }
  // A batch that already left the drafts keeps no owner behind.
  for (const [batchId, owner] of batchOwners) {
    if (owner === runnerId) {
      batchOwners.delete(batchId)
    }
  }
  return changed
}

/** The server answered the create-upload call with a 4xx: it will not take the file. */
const isClientRefusal = (error: unknown): boolean =>
  error instanceof ORPCError &&
  error.status >= HTTP_CLIENT_ERROR_MIN &&
  error.status < HTTP_SERVER_ERROR_MIN

const identityOf = (
  userId: string,
  workspaceId: string,
  conversationId: string,
): DraftIdentity => ({ userId, workspaceId, conversationId })

/**
 * Who a conversation's draft may be written and handed off for: `null` until
 * the session user, the draft's workspace and its saved draft are all known.
 */
const identityWhenReady = (
  userId: string | null,
  conversationId: string,
): DraftIdentity | null => {
  const workspace = draftWorkspaces.get(conversationId)
  return userId && workspace && restoredConversations.has(conversationId)
    ? identityOf(userId, workspace, conversationId)
    : null
}

/**
 * Uploads the files of a message when the agent presses Send, hands the parts
 * to the send queue in order, follows them until the channel accepts each, and
 * keeps every draft in the browser. Mounted once by `SendQueueRunner`, outside
 * the panes, so a running upload survives the message pane unmounting.
 */
export const useAttachmentUploadRunner = () => {
  const t = useTranslations()
  const runnerId = useId()
  const session = authClient.useSession()
  const userId = session?.data?.user.id ?? null
  const drafts = useComposerDraftStore((state) => state.drafts)
  const updateDraft = useComposerDraftStore((state) => state.updateDraft)
  const sendQueues = useChatStore((state) => state.sendQueues)
  const activeConversationId = useChatStore(
    (state) => state.activeConversationId,
  )
  const updateSendQueue = useChatStore((state) => state.updateSendQueue)
  const appendMessage = useChatStore((state) => state.appendMessage)
  const removeMessages = useChatStore((state) => state.removeMessages)
  const updateConversationViaMessage = useChatStore(
    (state) => state.updateConversationViaMessage,
  )

  const latest = useRef({
    t,
    userId,
    activeConversationId,
    sendQueues,
    updateSendQueue,
    appendMessage,
    removeMessages,
    updateConversationViaMessage,
  })
  latest.current = {
    t,
    userId,
    activeConversationId,
    sendQueues,
    updateSendQueue,
    appendMessage,
    removeMessages,
    updateConversationViaMessage,
  }

  // A clear ended the session (sign-out here, or learned from another tab):
  // the parts of a message with files still waiting in the queues are never
  // sent, and nothing below starts anything new.
  const isSessionEnded = useIsComposerSessionEnded()

  /**
   * Takes the waiting parts `isTaken` picks out of a conversation's queue and
   * removes their optimistic rows (and those of `alsoRemove`). `before` and
   * `after` change the queue around the take.
   */
  const takeWaitingParts = useCallback(
    (
      conversationId: string,
      isTaken: (
        item: QueuedSend<CreateMessageWithRoutingBypassRequest>,
      ) => boolean,
      options: {
        before?: QueueEdit
        after?: QueueEdit
        alsoRemove?: QueuedSend<CreateMessageWithRoutingBypassRequest>[]
      } = {},
    ): void => {
      let taken: QueuedSend<CreateMessageWithRoutingBypassRequest>[] = []
      latest.current.updateSendQueue(conversationId, (queue) => {
        const next = takeWaitingSends(
          options.before ? options.before(queue) : queue,
          isTaken,
        )
        taken = next.taken
        return options.after ? options.after(next.queue) : next.queue
      })
      latest.current.removeMessages(
        [...(options.alsoRemove ?? []), ...taken].flatMap((queued) =>
          queued.optimisticMessageId ? [queued.optimisticMessageId] : [],
        ),
      )
    },
    [],
  )

  useEffect(() => {
    if (!isSessionEnded) {
      return
    }
    for (const [conversationId, queue] of Object.entries(sendQueues)) {
      if (queue.waiting.some((item) => item.batchId !== undefined)) {
        takeWaitingParts(conversationId, (item) => item.batchId !== undefined)
      }
    }
  }, [isSessionEnded, sendQueues, takeWaitingParts])

  /**
   * Writes the conversation's draft to the browser, under the workspace it was
   * made in. `SAVE_SKIPPED` when there was nothing to write or no right to: no
   * draft, or no user, workspace or saved draft read yet (writing now could
   * replace it with this half-known one); a draft left unsaved for that reason
   * is written once they are known.
   */
  const saveNow = useCallback(
    async (
      conversationId: string,
    ): Promise<SaveResult | typeof SAVE_SKIPPED> => {
      const draft = useComposerDraftStore.getState().drafts[conversationId]
      if (!draft || isComposerSessionEnded()) {
        return SAVE_SKIPPED
      }
      const identity = identityWhenReady(latest.current.userId, conversationId)
      if (!identity) {
        dirtyConversations.add(conversationId)
        return SAVE_SKIPPED
      }
      dirtyConversations.delete(conversationId)
      return await getComposerDraftStorage().save(
        identity,
        recordFromDraft(draft),
      )
    },
    [],
  )

  const scheduleSave = useCallback(
    (conversationId: string) => {
      const pending = saveTimers.get(conversationId)
      if (pending) {
        clearTimeout(pending)
      }
      saveTimers.set(
        conversationId,
        setTimeout(() => {
          saveTimers.delete(conversationId)
          saveNow(conversationId)
        }, SAVE_DEBOUNCE_MS),
      )
    },
    [saveNow],
  )

  const startUpload = useCallback(
    async (
      conversationId: string,
      batchId: string,
      attachment: LocalAttachment,
    ): Promise<void> => {
      const workspace = draftWorkspaces.get(conversationId)
      if (!workspace || isComposerSessionEnded()) {
        return
      }
      const controller = new AbortController()
      controllers.set(attachment.id, controller)
      updateDraft(conversationId, (draft) =>
        markUploadStarted(draft, batchId, attachment.id),
      )
      let isCreated = false
      try {
        // Presigned just before the PUT: the URL only lives 5 minutes.
        const created =
          await client.messagesAPI.createAttachmentUploadAuthenticatedAPI({
            workspaceId: workspace,
            fileName: attachment.name,
            mimeType: attachment.mimeType,
            size: attachment.size,
          })
        isCreated = true
        if (controller.signal.aborted) {
          return
        }
        let lastPercent = -1
        await putFileWithProgress(
          created.uploadUrl,
          attachment.file,
          (percent) => {
            // The percent is whole: the bar has nothing to redraw otherwise.
            if (percent === lastPercent) {
              return
            }
            lastPercent = percent
            updateDraft(conversationId, (draft) =>
              markUploadProgress(draft, batchId, attachment.id, percent),
            )
          },
          controller.signal,
          created.contentType,
        )
        updateDraft(conversationId, (draft) =>
          markUploaded(draft, batchId, attachment.id, created.uploadId),
        )
      } catch (error) {
        if (error instanceof UploadAbortedError || controller.signal.aborted) {
          return
        }
        updateDraft(conversationId, (draft) =>
          markUploadFailed(
            draft,
            batchId,
            attachment.id,
            isCreated || !isClientRefusal(error)
              ? UPLOAD_FAILURES.transfer
              : UPLOAD_FAILURES.refused,
          ),
        )
      } finally {
        if (controllers.get(attachment.id) === controller) {
          controllers.delete(attachment.id)
        }
      }
    },
    [updateDraft],
  )

  /** Everything is uploaded: fix the parts, keep them safe, then queue them in order. */
  const handOff = useCallback(
    async (conversationId: string, draft: ComposerDraft): Promise<void> => {
      const batch = draft.batch
      if (!batch || handingOff.has(batch.batchId)) {
        return
      }
      // Send was pressed before the session user is known or before this
      // conversation's saved draft was read: the batch could not be kept safe
      // on disk yet, and a reload now would lose the files and the "may have
      // been sent" record. Wait; the user arriving or `markDraftRestored` runs
      // this again.
      const identity = identityWhenReady(latest.current.userId, conversationId)
      if (!identity) {
        return
      }
      const handed = markHandedOff(draft, batch.batchId)
      const handedBatch = handed.batch
      if (!handedBatch?.parts) {
        return
      }
      handingOff.add(batch.batchId)
      try {
        const queued: {
          item: QueuedSend<CreateMessageWithRoutingBypassRequest>
          text: string | undefined
        }[] = []
        const tracks: (PartTrack | undefined)[] = []
        for (const [index, part] of handedBatch.parts.entries()) {
          if (index < handedBatch.confirmedParts) {
            tracks.push(undefined)
            continue
          }
          const clientId = createId()
          const input = buildPartInput(handedBatch, part, clientId)
          const parsed = input
            ? createMessageWithRoutingBypassRequest.safeParse(input)
            : null
          if (!parsed?.success) {
            toast.error(latest.current.t("messages.unknownError"))
            updateDraft(conversationId, (current) =>
              releaseBatch(current, batch.batchId, 0, {
                mayHaveBeenSent: false,
              }),
            )
            return
          }
          const optimisticMessageId =
            part.text && !handedBatch.target.fields.isPrivateReply
              ? createId()
              : undefined
          queued.push({
            item: {
              clientId,
              input: parsed.data,
              batchId: batch.batchId,
              ...(optimisticMessageId && { optimisticMessageId }),
            },
            text: part.text,
          })
          tracks.push({ clientId, started: false, failed: false })
        }
        updateDraft(conversationId, (current) =>
          markHandedOff(current, batch.batchId),
        )
        // The batch is on disk with its upload ids before any part can reach
        // the customer: a reload then brings back the message to confirm.
        const saved = await saveNow(conversationId)
        // Only a batch kept on disk (or knowingly only in this tab's memory) is
        // sent. Discarded (another tab cleared the drafts while saving) or
        // skipped (the user went away meanwhile): nothing was sent, so the
        // files and text go back to the composer rather than wait in `sending`
        // (when the drafts were cleared there is no batch left to give back).
        if (
          saved !== SAVE_RESULTS.stored &&
          saved !== SAVE_RESULTS.memoryOnly
        ) {
          updateDraft(conversationId, (current) =>
            releaseBatch(current, batch.batchId, 0, {
              mayHaveBeenSent: false,
            }),
          )
          return
        }
        const stillThere =
          useComposerDraftStore.getState().drafts[conversationId]?.batch
            ?.batchId === batch.batchId
        if (!stillThere) {
          return
        }
        trackedParts.set(batch.batchId, tracks)
        // The agent may be looking at another customer by now: the row is shown
        // only in the thread it belongs to (the server's row arrives anyway).
        const isThreadOpen =
          latest.current.activeConversationId === conversationId
        const toEnqueue = queued.map(({ item }) =>
          isThreadOpen ? item : { ...item, optimisticMessageId: undefined },
        )
        for (const { item, text } of queued) {
          if (item.optimisticMessageId && text) {
            const optimistic = createOptimisticOutgoingMessage({
              id: item.optimisticMessageId,
              text,
              clientId: item.clientId,
              workspaceId: identity.workspaceId,
              conversationId,
              senderId: identity.userId,
            })
            if (isThreadOpen) {
              latest.current.appendMessage(optimistic)
            }
            latest.current.updateConversationViaMessage(optimistic)
          }
        }
        latest.current.updateSendQueue(conversationId, (queue) =>
          toEnqueue.reduce((next, item) => enqueueSend(next, item), queue),
        )
      } finally {
        handingOff.delete(batch.batchId)
      }
    },
    [saveNow, updateDraft],
  )

  /** No answer in time: the unsent parts leave the queue and the message may have been sent. */
  const releaseUnconfirmed = useCallback(
    (conversationId: string, batch: ComposerBatch): void => {
      takeWaitingParts(
        conversationId,
        (item) => item.batchId === batch.batchId,
        {
          after: (queue) => resumeSendQueue(queue, Date.now()),
        },
      )
      trackedParts.delete(batch.batchId)
      updateDraft(conversationId, (current) =>
        releaseBatch(current, batch.batchId, batch.confirmedParts, {
          mayHaveBeenSent: true,
        }),
      )
    },
    [takeWaitingParts, updateDraft],
  )

  /** Applies what the send queue says about the part the batch waits for. */
  const followParts = useCallback(
    (conversationId: string, draft: ComposerDraft): void => {
      const batch = draft.batch
      const track = batch
        ? trackedParts.get(batch.batchId)?.[batch.confirmedParts]
        : undefined
      if (!(batch && track)) {
        return
      }
      const queue = latest.current.sendQueues[conversationId]
      const action = nextBatchAction(track, queue)
      if (action === BATCH_ACTIONS.confirm) {
        updateDraft(conversationId, (current) =>
          confirmPart(current, batch.batchId, batch.confirmedParts),
        )
      } else if (action === BATCH_ACTIONS.markFailed) {
        patchTrack(batch.batchId, track.clientId, { failed: true })
      } else if (action === BATCH_ACTIONS.dropped) {
        // The agent discarded the held parts: nothing more to send or return.
        trackedParts.delete(batch.batchId)
        updateDraft(conversationId, (current) =>
          current.batch?.batchId === batch.batchId
            ? { ...current, phase: COMPOSER_PHASES.editing, batch: null }
            : current,
        )
      } else if (action === BATCH_ACTIONS.unconfirmed) {
        releaseUnconfirmed(conversationId, batch)
      }
    },
    [releaseUnconfirmed, updateDraft],
  )

  const onBatchPartStarted = useCallback(
    (batchId: string, clientId: string) => {
      patchTrack(batchId, clientId, { started: true })
    },
    [],
  )

  /** The server did not accept a part: decide what happens to the message. */
  const onBatchPartFailed = useCallback(
    (
      conversationId: string,
      item: QueuedSend<CreateMessageWithRoutingBypassRequest>,
      failure: BatchPartFailure,
    ) => {
      const batch =
        useComposerDraftStore.getState().drafts[conversationId]?.batch
      if (!batch || batch.batchId !== item.batchId) {
        return
      }
      const index = trackedParts
        .get(batch.batchId)
        ?.findIndex((track) => track?.clientId === item.clientId)
      const failedPart =
        index === undefined || index < 0 ? batch.confirmedParts : index
      takeWaitingParts(
        conversationId,
        (queued) => queued.batchId === batch.batchId,
        {
          before: (queue) => dropUnsentSend(queue, item.clientId, Date.now()),
          alsoRemove: [item],
        },
      )
      trackedParts.delete(batch.batchId)
      const giveBack = (mayHaveBeenSent: boolean, forgetUploadIds?: string[]) =>
        updateDraft(conversationId, (current) =>
          releaseBatch(current, batch.batchId, failedPart, {
            mayHaveBeenSent,
            ...(forgetUploadIds && { forgetUploadIds }),
          }),
        )
      if (failure.kind !== BATCH_PART_FAILURES.uploadInvalid) {
        giveBack(failure.kind === BATCH_PART_FAILURES.unknown)
        toast.error(failure.message)
        return
      }
      if (failure.reason === "notUploaded") {
        // The upload expired: the file is uploaded again from the draft, once
        // per file, and the parts not sent yet go on. A second answer for the
        // same file gives the message back below.
        const expired = batch.attachments.find(
          (attachment) =>
            attachment.kind === "local" &&
            attachment.uploadId === failure.uploadId,
        )
        const done = reuploadedFiles.get(batch.batchId) ?? new Set<string>()
        if (expired && !done.has(expired.id)) {
          reuploadedFiles.set(batch.batchId, done.add(expired.id))
          updateDraft(conversationId, (current) =>
            reuploadExpired(current, batch.batchId, [failure.uploadId]),
          )
          return
        }
      }
      const message = uploadInvalidMessage(failure.reason)
      toast.error(latest.current.t(message.key, message.values))
      // `alreadyUsed`: the message may exist, so the upload id stays in the
      // recovery and Send again reuses it (the server answers `alreadyUsed`
      // instead of sending twice). Every other reason needs a fresh upload.
      const isMaybeSent = failure.reason === "alreadyUsed"
      giveBack(isMaybeSent, isMaybeSent ? undefined : [failure.uploadId])
    },
    [takeWaitingParts, updateDraft],
  )

  // A conversation's saved draft was read: a Send that waited for it goes on.
  const [restoredTick, setRestoredTick] = useState(0)
  useEffect(() => {
    const onRestored = () => setRestoredTick((value) => value + 1)
    return onDraftRestoreChange(onRestored)
  }, [])

  // The saved draft of every conversation with work in the store is read once
  // the user is known, whether or not its composer is still on screen.
  useEffect(() => {
    if (!userId) {
      return
    }
    for (const conversationId of Object.keys(drafts)) {
      // A draft whose workspace is unknown is not read under the current one.
      const draftWorkspace = draftWorkspaces.get(conversationId)
      if (draftWorkspace) {
        restoreComposerDraft(identityOf(userId, draftWorkspace, conversationId))
      }
    }
  }, [drafts, userId])

  // Uploads, hand-off and following the queue, whenever a draft or a queue moves.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sendQueues` re-runs the follow-up when the queue moves
  useEffect(() => {
    if (isSessionEnded) {
      return
    }
    for (const conversationId of Object.keys(drafts)) {
      const draft = useComposerDraftStore.getState().drafts[conversationId]
      if (!(draft?.batch && claimBatch(draft.batch.batchId, runnerId))) {
        continue
      }
      if (draft.phase === COMPOSER_PHASES.uploading) {
        for (const attachment of nextUploads(draft)) {
          startUpload(conversationId, draft.batch.batchId, attachment)
        }
        if (isBatchUploaded(draft)) {
          handOff(conversationId, draft)
        }
      } else if (draft.phase === COMPOSER_PHASES.sending) {
        followParts(conversationId, draft)
      }
    }
    // Housekeeping: forget the parts of batches that ended.
    const liveBatches = new Set(
      Object.values(drafts).flatMap((draft) =>
        draft.batch ? [draft.batch.batchId] : [],
      ),
    )
    for (const batchId of trackedParts.keys()) {
      if (!liveBatches.has(batchId)) {
        trackedParts.delete(batchId)
      }
    }
    for (const batchId of batchOwners.keys()) {
      if (!liveBatches.has(batchId)) {
        batchOwners.delete(batchId)
      }
    }
    for (const batchId of reuploadedFiles.keys()) {
      if (!liveBatches.has(batchId)) {
        reuploadedFiles.delete(batchId)
      }
    }
  }, [
    drafts,
    followParts,
    handOff,
    isSessionEnded,
    restoredTick,
    runnerId,
    sendQueues,
    startUpload,
    userId,
  ])

  // Save the drafts that changed (or went away), a moment after the last change.
  const savedDrafts = useRef(drafts)
  useEffect(() => {
    const previous = savedDrafts.current
    savedDrafts.current = drafts
    for (const conversationId of new Set([
      ...Object.keys(previous),
      ...Object.keys(drafts),
    ])) {
      if (previous[conversationId] !== drafts[conversationId]) {
        // Noted when the change is accepted, not when it is saved: the save
        // waits for the saved draft to be read (and for the user), and a read
        // that was already running when this edit was made must not hand its
        // own draft over the edit as if nothing had happened. By conversation,
        // since the user and workspace may not be known yet.
        if (drafts[conversationId]) {
          getComposerDraftStorage().noteEdit(conversationId)
        }
        scheduleSave(conversationId)
      }
    }
  }, [drafts, scheduleSave])

  // A change skipped before the saved draft was read is written now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `restoredTick` re-runs it when a saved draft was read
  useEffect(() => {
    if (!userId) {
      return
    }
    for (const conversationId of [...dirtyConversations]) {
      if (restoredConversations.has(conversationId)) {
        scheduleSave(conversationId)
      }
    }
  }, [restoredTick, scheduleSave, userId])

  // Another account's leftovers and expired drafts go when the Inbox opens.
  useEffect(() => {
    if (!userId) {
      return
    }
    const storage = getComposerDraftStorage()
    storage.discardOtherUsers(userId).then(() => storage.purgeExpired())
  }, [userId])

  // Leaving the Inbox stops the uploads. Deferred one tick so React
  // StrictMode's second mount of this same runner (which runs the cleanup
  // first) cancels it. Another runner mounting does not: its chat store does
  // not hold this one's send queues.
  const pendingLeave = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (pendingLeave.current) {
      clearTimeout(pendingLeave.current)
      pendingLeave.current = null
    }
    return () => {
      pendingLeave.current = setTimeout(() => {
        pendingLeave.current = null
        for (const conversationId of leaveInbox(runnerId)) {
          saveNow(conversationId)
        }
      }, 0)
    }
  }, [runnerId, saveNow])

  // Closing the tab would lose what is uploading, queued, or only in memory.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      // An ended session reloads (or leaves) on purpose and its work is
      // dropped: a prompt here would leave a tab that cannot send or save.
      if (isComposerSessionEnded()) {
        return
      }
      const isBusy = Object.values(
        useComposerDraftStore.getState().drafts,
      ).some((draft) => draft.phase !== COMPOSER_PHASES.editing)
      const isQueued = Object.values(latest.current.sendQueues).some(
        (queue) => queue.waiting.length > 0 || queue.inFlight !== null,
      )
      if (isBusy || isQueued || getComposerDraftStorage().hasMemoryOnlyWork()) {
        event.preventDefault()
      }
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [])

  return {
    onBatchPartStarted,
    onBatchPartFailed,
  }
}
