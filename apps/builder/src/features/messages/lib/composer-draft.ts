import type { ChannelType } from "@chatbotx.io/utils/channel"
import {
  checkInboxAttachment,
  checkInboxMessageAttachments,
  INBOX_MAX_ATTACHMENTS,
  type InboxAttachmentRefusal,
} from "@chatbotx.io/utils/inbox-attachment-rules"
import type { InboxReplyKind } from "@chatbotx.io/utils/inbox-image-support"
import type { CreateMessageWithRoutingBypassRequest } from "../schema/mutation"

/**
 * Pure state machine behind one conversation's composer when it carries
 * attachments (the Inbox "paste and send several files" feature). Text-only
 * sends never enter it. Every function returns a new draft; nothing here reads
 * the clock, the network or the browser, so the upload runner, the storage and
 * the tray only have to apply what these functions decide.
 *
 * Life of a send with files: `beginSend` moves the text and files into a
 * `batch` and empties the composer (the agent can keep typing); the files are
 * uploaded (`uploading`); `markHandedOff` fixes the ordered parts and the
 * parts go to the send queue (`sending`); `confirmPart` removes each part once
 * the channel accepted it; a refusal or a cancel returns what was not sent to
 * the composer (`releaseBatch`).
 */

export const COMPOSER_PHASES = {
  /** Nothing is being sent. */
  editing: "editing",
  /** A batch is being uploaded. Send and adding files wait. */
  uploading: "uploading",
  /** A batch is handed to the send queue, not yet fully confirmed. */
  sending: "sending",
} as const
export type ComposerPhase =
  (typeof COMPOSER_PHASES)[keyof typeof COMPOSER_PHASES]

export const LOCAL_ATTACHMENT_STATUSES = {
  ready: "ready",
  uploading: "uploading",
  uploaded: "uploaded",
  failed: "failed",
} as const
export type LocalAttachmentStatus =
  (typeof LOCAL_ATTACHMENT_STATUSES)[keyof typeof LOCAL_ATTACHMENT_STATUSES]

export const UPLOAD_FAILURES = {
  /** The bytes did not reach storage (network, expired URL). */
  transfer: "transfer",
  /** The server refused to create the upload. */
  refused: "refused",
} as const
export type UploadFailure =
  (typeof UPLOAD_FAILURES)[keyof typeof UPLOAD_FAILURES]

/** A File Manager file: already stored, sent by id. */
export type LibraryAttachment = {
  kind: "library"
  /** The media file id. */
  id: string
  url: string
  name: string
  mimeType: string
  size: number
}

/** A file of this browser, uploaded when the agent presses Send. */
export type LocalAttachment = {
  kind: "local"
  /** Local id, unique in the draft. */
  id: string
  file: File
  name: string
  mimeType: string
  size: number
  status: LocalAttachmentStatus
  percent: number
  /** Known once the server created the upload. */
  uploadId: string | null
  failure: UploadFailure | null
}

export type DraftAttachment = LibraryAttachment | LocalAttachment

/** What a batch carries: the text and the files, in the order they were added. */
export type ComposerBatchContent = {
  text: string
  attachments: DraftAttachment[]
}

/** One message of the send: its text (first part only) and its files by id. */
export type ComposerBatchPart = {
  text?: string
  attachmentIds: string[]
}

/** The send input fields the composer fixes at Send, for every part. */
export type ComposerSendFields = Pick<
  CreateMessageWithRoutingBypassRequest,
  | "replyToMessageId"
  | "replyToMessageCreatedAt"
  | "isPrivateReply"
  | "bypassThreadControlLock"
>

/** Where a reply goes: the message replied to, and whether it is a private reply. */
export type ComposerReplyDestination = Required<
  Pick<ComposerSendFields, "replyToMessageId">
> &
  Pick<ComposerSendFields, "replyToMessageCreatedAt" | "isPrivateReply">

export type ComposerBatchTarget = ComposerSendTarget & {
  fields: ComposerSendFields
}

export type ComposerBatch = ComposerBatchContent & {
  batchId: string
  /**
   * What the agent was replying to when Send was pressed. The parts are split
   * and sent for this target even if the conversation view changes meanwhile.
   */
  target: ComposerBatchTarget
  /** Set at handoff; `null` while uploading. */
  parts: ComposerBatchPart[] | null
  /** Parts the channel has accepted. */
  confirmedParts: number
}

/**
 * A message that may already have been sent, with the target it was sent for:
 * Send again goes to the same place (a private reply stays a private reply).
 * To send it elsewhere the agent discards it and composes again.
 */
export type ComposerRecovery = ComposerBatchContent & {
  target: ComposerBatchTarget
}

export type ComposerDraft = {
  text: string
  attachments: DraftAttachment[]
  phase: ComposerPhase
  /** The message being uploaded or sent. `null` exactly while `editing`. */
  batch: ComposerBatch | null
  /**
   * A message that may already have been sent (the page reloaded, or the
   * submit answered with an error): the agent picks Discard or Send again, and
   * Send stays disabled until then.
   */
  recovery: ComposerRecovery | null
  /**
   * What the reply chip points at, kept per conversation like the text and the
   * files: written when the agent picks or clears the chip and when content
   * goes back to the composer, put back on the chip on every visit and after
   * a reload, cleared when the content is sent. `null` for no reply.
   */
  replyDestination: ComposerReplyDestination | null
}

export type ComposerTarget = { channel: ChannelType; kind: InboxReplyKind }

/** A target for the split: a review reply is never split either. */
export type ComposerSendTarget = ComposerTarget & { isReview: boolean }

export const createComposerDraft = (): ComposerDraft => ({
  text: "",
  attachments: [],
  phase: COMPOSER_PHASES.editing,
  batch: null,
  recovery: null,
  replyDestination: null,
})

export const createLocalAttachment = (
  file: File,
  id: string,
): LocalAttachment => ({
  kind: "local",
  id,
  file,
  name: file.name,
  mimeType: file.type || "application/octet-stream",
  size: file.size,
  status: LOCAL_ATTACHMENT_STATUSES.ready,
  percent: 0,
  uploadId: null,
  failure: null,
})

export const setDraftText = (
  draft: ComposerDraft,
  text: string,
): ComposerDraft => ({ ...draft, text })

/** Returned text goes in front of what was typed meanwhile, on its own line. */
export const mergeReturnedText = (returned: string, typed: string): string => {
  if (returned.trim() === "") {
    return typed
  }
  return typed.trim() === "" ? returned : `${returned}\n${typed}`
}

// -- Adding files ------------------------------------------------------------

export type EmptyFileRefusal = { reason: "empty"; fileName: string }
export type RuleFileRefusal = {
  reason: "rule"
  refusal: InboxAttachmentRefusal
}
export type ComposerFileRefusal = EmptyFileRefusal | RuleFileRefusal

export type AddAttachmentsResult = {
  draft: ComposerDraft
  added: number
  /** Refused by name, with the reason. */
  refused: ComposerFileRefusal[]
  /** Files that did not fit under the most attachments one message carries. */
  leftOut: number
}

const nothingAdded = (draft: ComposerDraft): AddAttachmentsResult => ({
  draft,
  added: 0,
  refused: [],
  leftOut: 0,
})

/** Files can be added only while nothing is being sent. */
export const canAddAttachments = (draft: ComposerDraft): boolean =>
  draft.phase === COMPOSER_PHASES.editing

const addCandidates = (
  draft: ComposerDraft,
  candidates: readonly DraftAttachment[],
  target: ComposerTarget,
): AddAttachmentsResult => {
  if (!canAddAttachments(draft)) {
    return nothingAdded(draft)
  }
  let attachments = draft.attachments
  let added = 0
  let leftOut = 0
  const refused: ComposerFileRefusal[] = []
  for (const candidate of candidates) {
    if (candidate.size === 0) {
      refused.push({ reason: "empty", fileName: candidate.name })
      continue
    }
    const fileRefusal = checkInboxAttachment(target, candidate)
    if (fileRefusal) {
      refused.push({ reason: "rule", refusal: fileRefusal })
      continue
    }
    // Every file in the tray counts toward the most one message carries,
    // including ones this target would refuse.
    if (attachments.length >= INBOX_MAX_ATTACHMENTS) {
      leftOut += 1
      continue
    }
    // Only the new file's own rules were checked above. For the whole list
    // look at count and part limits: a file already in the tray that this
    // target would refuse (the reply type changed) is left out here, so the
    // refusal never names it; it is named when sending.
    const next = [
      ...attachments.filter(
        (existing) => checkInboxAttachment(target, existing) === null,
      ),
      candidate,
    ]
    const messageRefusal = checkInboxMessageAttachments(target, {
      attachments: next,
    })
    if (messageRefusal?.reason === "tooManyAttachments") {
      leftOut += 1
      continue
    }
    if (messageRefusal) {
      refused.push({ reason: "rule", refusal: messageRefusal })
      continue
    }
    attachments = [...attachments, candidate]
    added += 1
  }
  return {
    draft: added > 0 ? { ...draft, attachments } : draft,
    added,
    refused,
    leftOut,
  }
}

/**
 * Adds files from this browser, one after another. A file that does not fit is
 * refused by name (empty, over the channel's size, a format it does not take)
 * or counted as left out (more than one message carries). The others still go
 * in. Duplicates are the caller's job ({@link splitDuplicateFiles}).
 */
export const addLocalFiles = (
  draft: ComposerDraft,
  files: readonly File[],
  target: ComposerTarget,
): AddAttachmentsResult =>
  addCandidates(
    draft,
    files.map((file) => createLocalAttachment(file, crypto.randomUUID())),
    target,
  )

/** Adds File Manager files; one already in the tray is skipped. */
export const addLibraryFiles = (
  draft: ComposerDraft,
  items: readonly Omit<LibraryAttachment, "kind">[],
  target: ComposerTarget,
): AddAttachmentsResult => {
  const present = new Set(draft.attachments.map((attachment) => attachment.id))
  const fresh = items.filter((item) => !present.has(item.id))
  return addCandidates(
    draft,
    fresh.map((item) => ({ ...item, kind: "library" as const })),
    target,
  )
}

export const removeAttachment = (
  draft: ComposerDraft,
  id: string,
): ComposerDraft =>
  canAddAttachments(draft)
    ? {
        ...draft,
        attachments: draft.attachments.filter((item) => item.id !== id),
      }
    : draft

/** Whether there is anything to send or keep: text beyond whitespace, or a file. */
export const hasContent = (content: {
  text: string
  attachments: readonly unknown[]
}): boolean => content.text.trim() !== "" || content.attachments.length > 0

/** Why the message as composed cannot go out on this channel, or `null`. */
export const refusalForSend = (
  target: ComposerTarget,
  content: ComposerBatchContent,
): InboxAttachmentRefusal | null =>
  checkInboxMessageAttachments(target, {
    ...(content.text.trim() !== "" && { text: content.text }),
    attachments: content.attachments,
  })
