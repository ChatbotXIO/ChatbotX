import { mediaLibraryFileRepository } from "@chatbotx.io/database/repositories"
import type { ChannelType } from "@chatbotx.io/utils/channel"
import {
  checkInboxMessageAttachments,
  formatInboxLimit,
  type InboxAttachmentMeta,
  type InboxAttachmentRefusal,
} from "@chatbotx.io/utils/inbox-attachment-rules"
import type { InboxReplyKind } from "@chatbotx.io/utils/inbox-image-support"
import { ChatbotXException, validationException } from "../errors"
import {
  type MessageAttachmentRef,
  type ResolvedAttachmentUpload,
  resolveAttachmentUploads,
  type UploadAttachmentRef,
} from "./attachment-upload"

/** A File Manager file as the send reads it. */
export type LibraryAttachmentFile = {
  path: string
  name: string
  mimeType: string
  size: number
}

/** An entry of `attachments` that is a presigned upload. */
export type UploadedOutgoingAttachment = {
  upload: ResolvedAttachmentUpload
}

/** An entry of `attachments` that is a File Manager file. */
export type LibraryOutgoingAttachment = {
  libraryFile: LibraryAttachmentFile
}

/**
 * One entry of `attachments`, in the caller's order: the upload or File
 * Manager file it came from.
 */
export type OutgoingAttachment =
  | UploadedOutgoingAttachment
  | LibraryOutgoingAttachment

/** The name, type and size of an entry, as the channel rules read them. */
export const attachmentSource = (
  attachment: OutgoingAttachment,
): InboxAttachmentMeta =>
  "upload" in attachment ? attachment.upload : attachment.libraryFile

const isUploadRef = (ref: MessageAttachmentRef): ref is UploadAttachmentRef =>
  "uploadId" in ref

/**
 * The workspace's Media Library files for `ids`, in the caller's order (it is
 * the order they are sent), in one query. An id that is not this workspace's
 * is refused, so a caller can't reference another workspace's storage object.
 */
export const resolveMediaLibraryFilesByIds = async (
  workspaceId: string,
  ids: string[],
): Promise<LibraryAttachmentFile[]> => {
  const files = await mediaLibraryFileRepository.findByIds({ workspaceId, ids })
  const filesById = new Map(files.map((file) => [file.id, file]))
  return ids.map((id) => {
    const file = filesById.get(id)
    if (!file) {
      throw new ChatbotXException("Media library file not found")
    }
    return file
  })
}

/**
 * Resolves `attachments` before any object is copied or claimed. Uploads must
 * be the caller's own (`userId` null = a token with no user); File Manager
 * files are looked up in the workspace.
 */
export async function resolveOutgoingAttachments(props: {
  workspaceId: string
  userId: string | null
  refs: MessageAttachmentRef[]
}): Promise<OutgoingAttachment[]> {
  const { workspaceId, userId, refs } = props
  const [uploads, libraryFiles] = await Promise.all([
    resolveAttachmentUploads({
      workspaceId,
      userId,
      uploadIds: refs.filter(isUploadRef).map((ref) => ref.uploadId),
    }),
    resolveMediaLibraryFilesByIds(
      workspaceId,
      refs.flatMap((ref) => ("mediaFileId" in ref ? [ref.mediaFileId] : [])),
    ),
  ])
  // Both lists follow the order of `refs`, so each kind is taken in turn.
  let uploadIndex = 0
  let libraryIndex = 0
  return refs.map((ref): OutgoingAttachment => {
    if (isUploadRef(ref)) {
      return { upload: uploads[uploadIndex++] }
    }
    return { libraryFile: libraryFiles[libraryIndex++] }
  })
}

/** The English sentence of a refusal, for an API caller; the composer words its own. */
const describeInboxAttachmentRefusal = (
  refusal: InboxAttachmentRefusal,
  channel: string,
): string => {
  switch (refusal.reason) {
    case "attachmentsNotSupported":
      return `The ${channel} channel can't send attachments here`
    case "kindNotSupported":
      return `${refusal.fileName}: the ${channel} channel can't send this kind of file here`
    case "formatNotSupported":
      return `${refusal.fileName} is not a format the ${channel} channel takes (${refusal.formats.join(", ")})`
    case "fileTooLarge":
      return `${refusal.fileName} is over the ${formatInboxLimit(refusal.maxBytes)} the ${channel} channel takes`
    case "tooManyAttachments":
      return `At most ${refusal.max} attachments can be sent here`
    case "tooManyMessages":
      return `The ${channel} channel takes at most ${refusal.max} messages in one send, the text included`
    default:
      return "A private reply is one message: text alone, images alone, or one file"
  }
}

/** Refuses, before anything is copied or claimed, a send the channel cannot take as composed. */
export const assertChannelAcceptsAttachments = (props: {
  channel: ChannelType
  kind: InboxReplyKind
  text?: string
  attachments: OutgoingAttachment[]
}): void => {
  const refusal = checkInboxMessageAttachments(
    { channel: props.channel, kind: props.kind },
    {
      text: props.text,
      attachments: props.attachments.map(attachmentSource),
    },
  )
  if (refusal) {
    throw validationException(
      "attachments",
      describeInboxAttachmentRefusal(refusal, props.channel),
    )
  }
}
