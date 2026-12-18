import {
  type InboxAttachmentRefusal,
  splitInboxMessage,
} from "@chatbotx.io/utils/inbox-attachment-rules"
import { resolveInboxReplyKind } from "@chatbotx.io/utils/inbox-image-support"
import {
  COMPOSER_PHASES,
  type ComposerBatch,
  type ComposerBatchContent,
  type ComposerBatchPart,
  type ComposerBatchTarget,
  type ComposerDraft,
  type ComposerRecovery,
  type ComposerReplyDestination,
  type ComposerSendFields,
  type ComposerSendTarget,
  type DraftAttachment,
  hasContent,
  LOCAL_ATTACHMENT_STATUSES,
  type LocalAttachment,
  mergeReturnedText,
  refusalForSend,
  type UploadFailure,
} from "./composer-draft"

/** The most files uploaded at the same time. */
const MAX_CONCURRENT_UPLOADS = 3

/** Bytes compared at a time when two files of the same size are checked. */
const COMPARE_CHUNK_BYTES = 256 * 1024

/**
 * The duplicate check and the send / upload / batch transitions of the
 * composer draft (see `composer-draft.ts` for the state and its life cycle).
 */

// -- Duplicates --------------------------------------------------------------

/**
 * Whether two blobs hold the same bytes. Blobs of different sizes are never
 * read; equal ones are read in chunks and the comparison stops at the first
 * difference.
 */
export const hasSameContent = async (
  first: Blob,
  second: Blob,
  chunkBytes = COMPARE_CHUNK_BYTES,
): Promise<boolean> => {
  if (first.size !== second.size) {
    return false
  }
  for (let start = 0; start < first.size; start += chunkBytes) {
    const end = Math.min(start + chunkBytes, first.size)
    const [a, b] = await Promise.all([
      first.slice(start, end).arrayBuffer(),
      second.slice(start, end).arrayBuffer(),
    ])
    const bytesA = new Uint8Array(a)
    const bytesB = new Uint8Array(b)
    for (let index = 0; index < bytesA.length; index += 1) {
      if (bytesA[index] !== bytesB[index]) {
        return false
      }
    }
  }
  return true
}

export type DuplicateSplit = { unique: File[]; duplicates: File[] }

/**
 * Separates the files whose content is already in the tray (or earlier in the
 * same paste) from the new ones. Names do not matter: two copies of one image
 * are one, two different files named `image.png` stay two.
 */
export const splitDuplicateFiles = async (
  existing: readonly File[],
  incoming: readonly File[],
): Promise<DuplicateSplit> => {
  const unique: File[] = []
  const duplicates: File[] = []
  for (const file of incoming) {
    let isDuplicate = false
    for (const known of [...existing, ...unique]) {
      if (await hasSameContent(known, file)) {
        isDuplicate = true
        break
      }
    }
    if (isDuplicate) {
      duplicates.push(file)
    } else {
      unique.push(file)
    }
  }
  return { unique, duplicates }
}

/** The files of this browser in the tray, for {@link splitDuplicateFiles}. */
export const localFilesOf = (draft: ComposerDraft): File[] =>
  draft.attachments.flatMap((attachment) =>
    attachment.kind === "local" ? [attachment.file] : [],
  )

// -- Sending -----------------------------------------------------------------

const isLocal = (attachment: DraftAttachment): attachment is LocalAttachment =>
  attachment.kind === "local"

const hasFiles = (draft: ComposerDraft): boolean => draft.attachments.length > 0

/**
 * Whether Send is enabled: nothing is being sent, no message waits for the
 * Discard / Send again choice, and there is something to send.
 */
export const canSend = (draft: ComposerDraft): boolean =>
  draft.phase === COMPOSER_PHASES.editing &&
  draft.recovery === null &&
  hasContent(draft)

export const BEGIN_SEND_STATUSES = {
  started: "started",
  /** The channel cannot send this message as composed: nothing started. */
  refused: "refused",
  /** Send is not allowed now, or there are no files (text-only sends skip the batch). */
  notApplicable: "notApplicable",
} as const

export type BeginSendStarted = {
  status: typeof BEGIN_SEND_STATUSES.started
  draft: ComposerDraft
}
export type BeginSendRefused = {
  status: typeof BEGIN_SEND_STATUSES.refused
  refusal: InboxAttachmentRefusal
}
export type BeginSendNotApplicable = {
  status: typeof BEGIN_SEND_STATUSES.notApplicable
}
export type BeginSendResult =
  | BeginSendStarted
  | BeginSendRefused
  | BeginSendNotApplicable

const startBatch = (
  draft: ComposerDraft,
  content: ComposerBatchContent,
  batchId: string,
  target: ComposerBatchTarget,
  rest: Pick<
    ComposerDraft,
    "text" | "attachments" | "recovery" | "replyDestination"
  >,
): BeginSendResult => {
  const refusal = refusalForSend(target, content)
  if (refusal) {
    return { status: BEGIN_SEND_STATUSES.refused, refusal }
  }
  return {
    status: BEGIN_SEND_STATUSES.started,
    draft: {
      ...draft,
      ...rest,
      phase: COMPOSER_PHASES.uploading,
      batch: {
        batchId,
        target,
        text: content.text,
        attachments: content.attachments,
        parts: null,
        confirmedParts: 0,
      },
    },
  }
}

/**
 * Checks the message against the channel, then moves the text and files into a
 * batch that remembers `target` and empties the composer. Nothing starts when
 * the channel refuses the message as composed.
 */
export const beginSend = (
  draft: ComposerDraft,
  batchId: string,
  target: ComposerBatchTarget,
): BeginSendResult =>
  canSend(draft) && hasFiles(draft)
    ? startBatch(draft, draft, batchId, target, {
        text: "",
        attachments: [],
        recovery: null,
        // The batch carries the destination from now on.
        replyDestination: null,
      })
    : { status: BEGIN_SEND_STATUSES.notApplicable }

/** The batch, when it is the one `batchId` names (an answer for an earlier batch is stale). */
const batchOf = (
  draft: ComposerDraft,
  batchId: string,
): ComposerBatch | null =>
  draft.batch?.batchId === batchId ? draft.batch : null

const updateBatchAttachment = (
  draft: ComposerDraft,
  batchId: string,
  id: string,
  update: (attachment: LocalAttachment) => LocalAttachment,
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  if (!batch) {
    return draft
  }
  return {
    ...draft,
    batch: {
      ...batch,
      attachments: batch.attachments.map((attachment) =>
        isLocal(attachment) && attachment.id === id
          ? update(attachment)
          : attachment,
      ),
    },
  }
}

const batchLocals = (draft: ComposerDraft): LocalAttachment[] =>
  draft.batch?.attachments.filter(isLocal) ?? []

/**
 * The files to start uploading now: those not started yet, as many as free
 * slots allow (three at a time), in the order they were added.
 */
export const nextUploads = (draft: ComposerDraft): LocalAttachment[] => {
  if (draft.phase !== COMPOSER_PHASES.uploading) {
    return []
  }
  const locals = batchLocals(draft)
  const running = locals.filter(
    (attachment) => attachment.status === LOCAL_ATTACHMENT_STATUSES.uploading,
  ).length
  return locals
    .filter(
      (attachment) => attachment.status === LOCAL_ATTACHMENT_STATUSES.ready,
    )
    .slice(0, Math.max(0, MAX_CONCURRENT_UPLOADS - running))
}

export const markUploadStarted = (
  draft: ComposerDraft,
  batchId: string,
  id: string,
): ComposerDraft =>
  updateBatchAttachment(draft, batchId, id, (attachment) => ({
    ...attachment,
    status: LOCAL_ATTACHMENT_STATUSES.uploading,
    percent: 0,
    failure: null,
  }))

export const markUploadProgress = (
  draft: ComposerDraft,
  batchId: string,
  id: string,
  percent: number,
): ComposerDraft =>
  updateBatchAttachment(draft, batchId, id, (attachment) =>
    attachment.status === LOCAL_ATTACHMENT_STATUSES.uploading
      ? { ...attachment, percent: Math.min(100, Math.max(0, percent)) }
      : attachment,
  )

export const markUploaded = (
  draft: ComposerDraft,
  batchId: string,
  id: string,
  uploadId: string,
): ComposerDraft =>
  updateBatchAttachment(draft, batchId, id, (attachment) => ({
    ...attachment,
    status: LOCAL_ATTACHMENT_STATUSES.uploaded,
    percent: 100,
    uploadId,
    failure: null,
  }))

export const markUploadFailed = (
  draft: ComposerDraft,
  batchId: string,
  id: string,
  failure: UploadFailure,
): ComposerDraft =>
  updateBatchAttachment(draft, batchId, id, (attachment) => ({
    ...attachment,
    status: LOCAL_ATTACHMENT_STATUSES.failed,
    percent: 0,
    failure,
  }))

/** Retry uploads only what failed; uploaded files are not sent again. */
export const retryFailedUploads = (
  draft: ComposerDraft,
  batchId: string,
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  if (!batch || draft.phase !== COMPOSER_PHASES.uploading) {
    return draft
  }
  return {
    ...draft,
    batch: {
      ...batch,
      attachments: batch.attachments.map((attachment) =>
        isLocal(attachment) &&
        attachment.status === LOCAL_ATTACHMENT_STATUSES.failed
          ? {
              ...attachment,
              status: LOCAL_ATTACHMENT_STATUSES.ready,
              failure: null,
            }
          : attachment,
      ),
    },
  }
}

export const hasFailedUploads = (draft: ComposerDraft): boolean =>
  batchLocals(draft).some(
    (attachment) => attachment.status === LOCAL_ATTACHMENT_STATUSES.failed,
  )

/** True when the batch has no file left to upload (library files need none). */
export const isBatchUploaded = (draft: ComposerDraft): boolean =>
  draft.batch !== null &&
  batchLocals(draft).every(
    (attachment) => attachment.status === LOCAL_ATTACHMENT_STATUSES.uploaded,
  )

export type BatchProgress = { done: number; total: number }

/** "Uploading 2 of 3": files uploaded of the files this browser uploads. */
export const uploadProgress = (draft: ComposerDraft): BatchProgress => {
  const locals = batchLocals(draft)
  return {
    done: locals.filter(
      (attachment) => attachment.status === LOCAL_ATTACHMENT_STATUSES.uploaded,
    ).length,
    total: locals.length,
  }
}

/**
 * Maps a message to the parts the composer sends one by one: one part per
 * delivery the channel makes ({@link splitInboxMessage}), the text only in the
 * first part. A comment, review or private reply is never split.
 */
export const splitDraftIntoParts = (
  target: ComposerSendTarget,
  content: ComposerBatchContent,
): ComposerBatchPart[] => {
  const text = content.text.trim() === "" ? undefined : content.text
  if (target.kind !== "message" || target.isReview) {
    return [
      {
        ...(text !== undefined && { text }),
        attachmentIds: content.attachments.map((item) => item.id),
      },
    ]
  }
  return splitInboxMessage(target.channel, {
    ...(text !== undefined && { text }),
    attachments: content.attachments,
  }).map((part) => ({
    ...(part.text !== undefined && { text: part.text }),
    attachmentIds: part.attachments.map((item) => item.id),
  }))
}

/**
 * Every file is uploaded: the parts are fixed (split for the target captured
 * at Send) and handed to the send queue.
 * A batch that already has parts (files uploaded again after an expired
 * upload) keeps them and the count of parts already confirmed.
 */
export const markHandedOff = (
  draft: ComposerDraft,
  batchId: string,
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  if (!(batch && isBatchUploaded(draft))) {
    return draft
  }
  return {
    ...draft,
    phase: COMPOSER_PHASES.sending,
    batch: {
      ...batch,
      parts: batch.parts ?? splitDraftIntoParts(batch.target, batch),
    },
  }
}

/** The channel accepted one more part; the last one ends the batch. */
export const confirmPart = (
  draft: ComposerDraft,
  batchId: string,
  partIndex: number,
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  // Only the next unconfirmed part of this batch counts: a repeated or stale
  // answer (a late event, a retry) changes nothing.
  if (!batch?.parts || partIndex !== batch.confirmedParts) {
    return draft
  }
  const confirmedParts = batch.confirmedParts + 1
  return confirmedParts >= batch.parts.length
    ? { ...draft, phase: COMPOSER_PHASES.editing, batch: null }
    : { ...draft, batch: { ...batch, confirmedParts } }
}

/** The files of a part, in the part's order, from the batch. */
export const partAttachments = (
  batch: ComposerBatch,
  part: ComposerBatchPart,
): DraftAttachment[] =>
  part.attachmentIds.flatMap((id) =>
    batch.attachments.filter((attachment) => attachment.id === id),
  )

const unsentParts = (
  batch: ComposerBatch,
  fromPart: number,
): ComposerBatchPart[] =>
  batch.parts?.slice(Math.max(fromPart, batch.confirmedParts)) ?? []

const unsentContent = (
  batch: ComposerBatch,
  fromPart: number,
): ComposerBatchContent => {
  if (!batch.parts) {
    return { text: batch.text, attachments: batch.attachments }
  }
  const unsent = unsentParts(batch, fromPart)
  const unsentIds = new Set(unsent.flatMap((part) => part.attachmentIds))
  return {
    text: unsent.map((part) => part.text ?? "").join(""),
    attachments: batch.attachments.filter((attachment) =>
      unsentIds.has(attachment.id),
    ),
  }
}

/** An unfinished upload is not kept: the file is sent again next time. */
const settleForReturn = (
  attachment: DraftAttachment,
  forgottenUploadIds: ReadonlySet<string>,
): DraftAttachment => {
  if (!isLocal(attachment)) {
    return attachment
  }
  const isForgotten =
    attachment.uploadId !== null && forgottenUploadIds.has(attachment.uploadId)
  const isUnfinished =
    attachment.status !== LOCAL_ATTACHMENT_STATUSES.uploaded || isForgotten
  return isUnfinished
    ? {
        ...attachment,
        status: LOCAL_ATTACHMENT_STATUSES.ready,
        percent: 0,
        uploadId: null,
        failure: null,
      }
    : attachment
}

export type ReleaseOptions = {
  /** The submit may have created the message: nothing is sent by itself. */
  mayHaveBeenSent: boolean
  /** Uploads the server no longer knows: those files are uploaded again. */
  forgetUploadIds?: readonly string[]
}

/** The destination a send's fields name, or `null` when it replies to nothing. */
const destinationOf = (
  fields: ComposerSendFields,
): ComposerReplyDestination | null =>
  fields.replyToMessageId
    ? {
        replyToMessageId: fields.replyToMessageId,
        replyToMessageCreatedAt: fields.replyToMessageCreatedAt,
        isPrivateReply: fields.isPrivateReply,
      }
    : null

const isSameDestination = (
  current: ComposerReplyDestination | null,
  other: ComposerReplyDestination | null,
): boolean =>
  current?.replyToMessageId === other?.replyToMessageId &&
  current?.isPrivateReply === other?.isPrivateReply

/**
 * Puts content into the single recovery slot. An occupied slot is never
 * overwritten (a recovery and a batch cannot coexist by construction, so this
 * only guards old stored drafts): the content is added to it, nothing is lost
 * and nothing is sent by itself.
 */
const intoRecovery = (
  existing: ComposerRecovery | null,
  added: ComposerRecovery,
): ComposerRecovery =>
  existing
    ? {
        ...existing,
        text: mergeReturnedText(existing.text, added.text),
        attachments: [...existing.attachments, ...added.attachments],
      }
    : added

/**
 * Ends the batch and gives back what was not sent, from part `fromPart` on
 * (all of it when the parts were not fixed yet). It goes into the composer in
 * front of what was typed meanwhile, with the destination it was sent to, when
 * the composer is empty or holds the same destination. Otherwise (the agent
 * typed under another destination, or the message may already exist) it waits
 * as a `recovery` for the agent's choice, with its own target: the draft the
 * agent is writing is never touched. Used for a cancel, a refusal and an
 * unconfirmed send.
 */
export const releaseBatch = (
  draft: ComposerDraft,
  batchId: string,
  fromPart: number,
  options: ReleaseOptions,
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  if (!batch) {
    return draft
  }
  const forgotten = new Set(options.forgetUploadIds)
  const content = unsentContent(batch, fromPart)
  const returned: ComposerBatchContent = {
    text: content.text,
    attachments: content.attachments.map((attachment) =>
      settleForReturn(attachment, forgotten),
    ),
  }
  const base: ComposerDraft = {
    ...draft,
    phase: COMPOSER_PHASES.editing,
    batch: null,
  }
  // Send cleared the reply chip: the content goes back with what it replied to.
  const batchDestination = destinationOf(batch.target.fields)
  const isMergedBack =
    !options.mayHaveBeenSent &&
    (!hasContent(draft) ||
      isSameDestination(batchDestination, draft.replyDestination))
  if (!isMergedBack) {
    return {
      ...base,
      recovery: intoRecovery(draft.recovery, {
        ...returned,
        target: batch.target,
      }),
    }
  }
  return {
    ...base,
    text: mergeReturnedText(returned.text, draft.text),
    attachments: [...returned.attachments, ...draft.attachments],
    replyDestination: batchDestination ?? draft.replyDestination,
  }
}

/** The agent picked, changed or cleared the reply chip. */
export const setReplyDestination = (
  draft: ComposerDraft,
  destination: ComposerReplyDestination | null,
): ComposerDraft =>
  isSameDestination(draft.replyDestination, destination)
    ? draft
    : { ...draft, replyDestination: destination }

/**
 * The stored destination cannot be put on the chip (the replied message is not
 * in the thread, or the thread did not load). Nothing was sent, so the unsent
 * content goes with it: text, files and destination are all dropped, leaving
 * an empty draft. The text is never kept without its destination (a private
 * reply would go out as a public one). While a batch runs or a recovery
 * waits, the slot is taken: nothing changes, the destination stays and Send
 * stays off (the chip does not show it) until it is free and this runs again.
 */
export const dropUnresolvedDestination = (
  draft: ComposerDraft,
): ComposerDraft =>
  !draft.replyDestination ||
  draft.batch ||
  draft.phase !== COMPOSER_PHASES.editing ||
  draft.recovery
    ? draft
    : { ...draft, text: "", attachments: [], replyDestination: null }

/**
 * Whether leaving this conversation would lose its draft: the draft has
 * content, replies to a message, and a fresh load (the newest `pageSize`
 * messages, the loaded thread is oldest first) would not bring that message
 * back, so `dropUnresolvedDestination` would drop it on return. Drops that
 * wait (batch, recovery) lose nothing, so the check asks the drop itself.
 */
export const wouldLoseDraftOnLeave = (
  draft: ComposerDraft | undefined,
  loadedMessages: ReadonlyArray<{ id: string }>,
  pageSize: number,
): boolean => {
  if (
    !(draft?.replyDestination && hasContent(draft)) ||
    dropUnresolvedDestination(draft) === draft
  ) {
    return false
  }
  const { replyToMessageId } = draft.replyDestination
  return !loadedMessages
    .slice(-pageSize)
    .some((message) => message.id === replyToMessageId)
}

/**
 * Merges the draft read back from the browser into the one in the store. Like
 * `releaseBatch`, it goes in front of what is there when that is empty or has
 * the same destination. Otherwise (the agent already typed under another
 * destination while the read was pending) the current draft is not touched
 * and the read content waits as a `recovery` with its own destination, so it is
 * never sent under the wrong one. A recovery that already waits with another
 * destination is kept and the read content is dropped (never joined to it).
 * What is happening now (phase, batch) stays. Normally the composer is not
 * editable until this read is done, so the current draft is empty; it holds
 * content only when the session user arrived after the composer was released
 * to memory-only editing.
 */
export const mergeRestoredDraft = (
  current: ComposerDraft,
  restored: ComposerDraft,
  channel: ComposerSendTarget["channel"],
  isReview: boolean,
): ComposerDraft => {
  const recovery = current.recovery ?? restored.recovery
  const destination = restored.replyDestination
  if (
    hasContent(restored) &&
    hasContent(current) &&
    !isSameDestination(current.replyDestination, destination)
  ) {
    // The single recovery slot is taken by content with another destination:
    // the slot is kept as it is and this content is not added to it (private
    // text would be sent with a public reply). It is not written back either:
    // the next save of the draft replaces the stored copy.
    if (
      recovery &&
      !isSameDestination(destinationOf(recovery.target.fields), destination)
    ) {
      return { ...current, recovery }
    }
    return {
      ...current,
      recovery: intoRecovery(recovery, {
        text: restored.text,
        attachments: restored.attachments,
        target: {
          channel,
          kind: resolveInboxReplyKind({
            channel,
            hasReplyTarget: destination !== null,
            isPrivateReply: destination?.isPrivateReply === true,
          }),
          isReview,
          fields: destination ?? {},
        },
      }),
    }
  }
  return {
    ...current,
    text: mergeReturnedText(restored.text, current.text),
    attachments: [...restored.attachments, ...current.attachments],
    recovery,
    replyDestination: hasContent(current)
      ? current.replyDestination
      : (destination ?? current.replyDestination),
  }
}

/** The agent cancels while the files are uploading. */
export const cancelBatch = (draft: ComposerDraft): ComposerDraft =>
  draft.batch && draft.phase === COMPOSER_PHASES.uploading
    ? releaseBatch(draft, draft.batch.batchId, 0, { mayHaveBeenSent: false })
    : draft

/**
 * The server no longer has these uploads (`notUploaded`: they expired). They
 * are uploaded again from the draft, then the remaining parts go on.
 */
export const reuploadExpired = (
  draft: ComposerDraft,
  batchId: string,
  uploadIds: readonly string[],
): ComposerDraft => {
  const batch = batchOf(draft, batchId)
  if (!batch) {
    return draft
  }
  const expired = new Set(uploadIds)
  const attachments = batch.attachments.map((attachment) =>
    settleForReturn(attachment, expired),
  )
  return {
    ...draft,
    phase: COMPOSER_PHASES.uploading,
    batch: { ...batch, attachments },
  }
}

/** The agent chose Discard: the message that may have been sent is dropped. */
export const discardRecovery = (draft: ComposerDraft): ComposerDraft => ({
  ...draft,
  recovery: null,
})

/**
 * The agent chose Send again: the message becomes a batch again for the
 * target it was first sent for (still checked), with the same upload ids, so if the first one exists the server answers `alreadyUsed`
 * instead of sending it twice.
 */
export const resendRecovery = (
  draft: ComposerDraft,
  batchId: string,
): BeginSendResult => {
  const { recovery } = draft
  if (!recovery || draft.phase !== COMPOSER_PHASES.editing) {
    return { status: BEGIN_SEND_STATUSES.notApplicable }
  }
  return startBatch(draft, recovery, batchId, recovery.target, {
    text: draft.text,
    attachments: draft.attachments,
    recovery: null,
    replyDestination: draft.replyDestination,
  })
}
