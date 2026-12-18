import type { AttachmentUploadInvalidReason } from "@chatbotx.io/database/partials"
import { z } from "zod"
import type { messageAttachmentsField } from "../schema/attachment-upload"
import type {
  ComposerBatch,
  ComposerBatchPart,
  DraftAttachment,
} from "./composer-draft"
import { partAttachments } from "./composer-draft-send"
import type { SendQueue } from "./send-queue"

/**
 * Builder-only field the send queue adds to every part of a message with files
 * (a text-only first part included); the action strips it. It makes the action
 * classify a refusal before anything was created for every part, not only for
 * those with files.
 */
export const batchPartMarker = z.object({
  isBatchPart: z.literal(true).optional(),
})

/** One entry of the public `attachments` list. */
export type AttachmentRef = z.infer<typeof messageAttachmentsField>[number]

/** The send input of one part of a message with files, before it is parsed. */
export type PartSendInput = {
  clientId: string
  text?: string
  attachments?: AttachmentRef[]
} & ComposerBatch["target"]["fields"]

/**
 * The public reference of a file: an upload by its id, a File Manager file by
 * its id. A file of this browser that is not uploaded yet has none.
 */
export const attachmentRefOf = (
  attachment: DraftAttachment,
): AttachmentRef | null => {
  if (attachment.kind === "library") {
    return { mediaFileId: attachment.id }
  }
  return attachment.uploadId === null ? null : { uploadId: attachment.uploadId }
}

/**
 * The input of one part: its text (first part only), its files in order and
 * the target captured at Send. `null` when a file of the part has no upload.
 */
export const buildPartInput = (
  batch: ComposerBatch,
  part: ComposerBatchPart,
  clientId: string,
): PartSendInput | null => {
  const attachments: AttachmentRef[] = []
  for (const attachment of partAttachments(batch, part)) {
    const ref = attachmentRefOf(attachment)
    if (!ref) {
      return null
    }
    attachments.push(ref)
  }
  return {
    ...batch.target.fields,
    clientId,
    ...(part.text !== undefined && { text: part.text }),
    // A text part has no files: an empty list is invalid, so it is left out.
    ...(attachments.length > 0 && { attachments }),
  }
}

/** What the runner knows about one part it handed to the send queue. */
export type PartTrack = {
  clientId: string
  /** The queue submitted it to the server. */
  started: boolean
  /** The channel failed it (the queue was held for it). */
  failed: boolean
}

export const BATCH_ACTIONS = {
  wait: "wait",
  /** The channel accepted the part. */
  confirm: "confirm",
  /** The part failed in the channel; its bubble offers Resend. */
  markFailed: "markFailed",
  /** No answer in time: the message may have been sent. */
  unconfirmed: "unconfirmed",
  /** The part left the queue without being sent (the agent discarded it). */
  dropped: "dropped",
} as const

export type BatchAction = (typeof BATCH_ACTIONS)[keyof typeof BATCH_ACTIONS]

/**
 * What to do next with the part of `track`, from the send queue's state. The
 * queue only says "waiting", "in flight" or "held"; the track says whether the
 * part was ever submitted, so a part that vanished from the queue unsent is not
 * mistaken for an accepted one.
 */
export const nextBatchAction = <TInput>(
  track: PartTrack,
  queue: SendQueue<TInput> | undefined,
): BatchAction => {
  if (!queue) {
    return track.started ? BATCH_ACTIONS.confirm : BATCH_ACTIONS.dropped
  }
  if (queue.waiting.some((item) => item.clientId === track.clientId)) {
    return BATCH_ACTIONS.wait
  }
  if (queue.inFlight?.clientId === track.clientId) {
    return BATCH_ACTIONS.wait
  }
  if (!track.started) {
    return BATCH_ACTIONS.dropped
  }
  const isHeldForThisPart = queue.heldBy?.clientId === track.clientId
  if (isHeldForThisPart && queue.holdReason === "unconfirmed") {
    return BATCH_ACTIONS.unconfirmed
  }
  if (isHeldForThisPart && queue.holdReason === "failed") {
    return BATCH_ACTIONS.markFailed
  }
  if (track.failed) {
    // Resent by hand: wait until the queue is free again.
    return queue.holdReason !== null || queue.inFlight !== null
      ? BATCH_ACTIONS.wait
      : BATCH_ACTIONS.confirm
  }
  return BATCH_ACTIONS.confirm
}

/** How a submit that the server did not accept ended. */
export const BATCH_PART_FAILURES = {
  /** The server answered that nothing was created (a 4xx, a validation error). */
  refused: "refused",
  /** An upload of the message cannot be used. */
  uploadInvalid: "uploadInvalid",
  /** The answer is unknown (network, server error): the message may exist. */
  unknown: "unknown",
} as const

export type BatchPartRefused = {
  kind: typeof BATCH_PART_FAILURES.refused
  message: string
}
export type BatchPartUploadInvalid = {
  kind: typeof BATCH_PART_FAILURES.uploadInvalid
  uploadId: string
  reason: AttachmentUploadInvalidReason
}
export type BatchPartUnknown = {
  kind: typeof BATCH_PART_FAILURES.unknown
  message: string
}
export type BatchPartFailure =
  | BatchPartRefused
  | BatchPartUploadInvalid
  | BatchPartUnknown
