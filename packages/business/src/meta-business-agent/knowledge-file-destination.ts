import type {
  TemporaryFileErrorCode,
  TemporaryFilePurpose,
} from "@chatbotx.io/database/partials"
import type {
  KnowledgeFile,
  MetaBusinessAgentErrorCode,
} from "@chatbotx.io/integration-meta-business-agent"
import {
  KNOWLEDGE_FILE_EXTENSIONS,
  MAX_KNOWLEDGE_FILE_BYTES,
} from "@chatbotx.io/integration-meta-business-agent/constants"
import type { uploadKnowledgeFile } from "@chatbotx.io/integration-meta-business-agent/node/file-upload"
import { ChatbotXException, notFoundException } from "../errors"
import type {
  TemporaryFileDestination,
  TemporaryFileFailureClass,
  TemporaryFileIntake,
  TemporaryFilePolicy,
  TemporaryFileScope,
} from "../temporary-file/destination"
import { buildDestinationName } from "../temporary-file/destination-name"
import {
  isMetaBusinessAgentFailure,
  metaBusinessAgentBusyException,
  metaBusinessAgentFileTooLargeException,
  metaBusinessAgentFileTypeUnsupportedException,
  metaBusinessAgentTooManyUploadsException,
  metaBusinessAgentUploadNotFoundException,
} from "./errors"
import type { MetaBusinessAgentGateway } from "./gateway"
import {
  callMeta,
  findTarget,
  invalidateOverview,
  requireTarget,
} from "./runtime"
import type { MetaBusinessAgentTarget } from "./target"

/** Unfinished uploads one inbox and one workspace may hold at a time. */
const MAX_UNFINISHED_UPLOADS_PER_INBOX = 5
const MAX_UNFINISHED_UPLOADS_PER_WORKSPACE = 10

export const KNOWLEDGE_FILE_PURPOSE =
  "metaBusinessAgentKnowledge" satisfies TemporaryFilePurpose

const NOT_FOUND_CODE = "notFound"

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/**
 * How long knowledge files wait at each step. The lease is longer than the 10
 * minute Meta call, so a live attempt never loses it.
 */
const KNOWLEDGE_FILE_POLICY: TemporaryFilePolicy = {
  // The presigned PUT works for 5 minutes; an hour more for a slow browser to complete.
  uploadAllowanceMs: 65 * MINUTE_MS,
  leaseMs: 15 * MINUTE_MS,
  recoveryDelayMs: 10 * MINUTE_MS,
  latePutGuardMs: 10 * MINUTE_MS,
  failureRetentionMs: 30 * DAY_MS,
  // A file removed at Meta has nothing left to show: its row goes once storage is clean.
  removedRetentionMs: 0,
}

const KNOWLEDGE_FILE_MIME_TYPES = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
} as const satisfies Record<(typeof KNOWLEDGE_FILE_EXTENSIONS)[number], string>

/** The inbox of a scope, `null` when it has none: a knowledge file belongs to an inbox. */
const inboxScope = (scope: TemporaryFileScope) =>
  scope.inboxId
    ? { workspaceId: scope.workspaceId, inboxId: scope.inboxId }
    : null

/**
 * The number behind an inbox, `null` once the inbox or its integration is gone
 * (deleted, or a channel Meta's agent no longer covers): the worker then ends
 * the file as unavailable instead of retrying.
 */
const findKnowledgeFileTarget = async (
  scope: TemporaryFileScope,
): Promise<MetaBusinessAgentTarget | null> => {
  const inbox = inboxScope(scope)
  if (!inbox) {
    return null
  }
  try {
    return await findTarget(inbox)
  } catch (error) {
    if (error instanceof ChatbotXException && error.code === NOT_FOUND_CODE) {
      return null
    }
    throw error
  }
}

/** The ids Meta lists under a destination name: one is delivered, none is unknown. */
export const deliveredIdsIn = (
  files: KnowledgeFile[],
  destinationName: string,
): string[] =>
  files
    .filter((file) => file.file_name === destinationName)
    .map((file) => file.id)

/**
 * The API side of the knowledge-files destination (`metaBusinessAgentKnowledge`):
 * everything but sending the bytes, which needs Node-only code and is added by
 * `createMetaBusinessAgentKnowledgeDestination` in the worker.
 */
export const createMetaBusinessAgentKnowledgeIntake = (
  gateway: MetaBusinessAgentGateway,
): TemporaryFileIntake<MetaBusinessAgentTarget> => ({
  purpose: KNOWLEDGE_FILE_PURPOSE,
  ownerScope: "inbox",
  maxBytes: MAX_KNOWLEDGE_FILE_BYTES,
  limits: {
    perInbox: MAX_UNFINISHED_UPLOADS_PER_INBOX,
    perWorkspace: MAX_UNFINISHED_UPLOADS_PER_WORKSPACE,
  },
  errors: {
    notFound: metaBusinessAgentUploadNotFoundException,
    tooManyFiles: metaBusinessAgentTooManyUploadsException,
    fileTooLarge: metaBusinessAgentFileTooLargeException,
    busy: metaBusinessAgentBusyException,
  },
  policy: KNOWLEDGE_FILE_POLICY,
  validate: (input) => {
    const { name, extension } = buildDestinationName({
      fileName: input.fileName,
      allowedExtensions: KNOWLEDGE_FILE_EXTENSIONS,
      unsupportedType: metaBusinessAgentFileTypeUnsupportedException,
    })
    return {
      destinationName: name,
      mimeType: KNOWLEDGE_FILE_MIME_TYPES[extension],
    }
  },
  scopeKey: (target) => target.entityId,
  requireTarget: (scope) => {
    const inbox = inboxScope(scope)
    if (!inbox) {
      throw notFoundException("Inbox not found")
    }
    return requireTarget(inbox)
  },
  findTarget: findKnowledgeFileTarget,
  findDeliveredIds: async (target, destinationName) => {
    const files = await callMeta("read", () => gateway.listFiles(target))
    return deliveredIdsIn(files, destinationName)
  },
  afterDelivered: async (file) => {
    if (file.inboxId) {
      await invalidateOverview(file.inboxId)
    }
  },
})

/**
 * By Meta's error code, for an error that carried an HTTP answer or a refused
 * connection (`outcomeUnknown` is checked first). A definite refusal that a retry
 * cannot fix (no access, terms, onboarding, routing, payment, a missing number) is
 * `refused`: final, with a code that tells the user the cause.
 */
const FAILURE_CLASS_BY_CODE: Record<
  MetaBusinessAgentErrorCode,
  TemporaryFileFailureClass
> = {
  rateLimited: "notApplied",
  unavailable: "notApplied",
  termsRequired: "refused",
  noAccess: "refused",
  notOnboarded: "refused",
  notFound: "refused",
  routingSetupRequired: "refused",
  paymentRequired: "refused",
  alreadyExists: "maybeApplied",
  conflict: "maybeApplied",
  invalidResponse: "maybeApplied",
  contentRejected: "rejected",
  invalidRequest: "rejected",
}

/** The error code a `refused` file ends with; a missing number is the same as a gone inbox. */
const REFUSAL_ERROR_CODE: Partial<
  Record<MetaBusinessAgentErrorCode, TemporaryFileErrorCode>
> = {
  notFound: "targetUnavailable",
  noAccess: "accessDenied",
  termsRequired: "notReady",
  notOnboarded: "notReady",
  routingSetupRequired: "notReady",
  paymentRequired: "notReady",
}

/** Sends one knowledge file to Meta; the worker passes `uploadKnowledgeFile`, the only Node-only part (type-only import here). */
type UploadKnowledgeFile = typeof uploadKnowledgeFile

type KnowledgeFileContent = Parameters<UploadKnowledgeFile>[1]["content"]

/**
 * What a failed upload call means for the row (the vendor exception contract,
 * `integrations/meta-business-agent/src/exception.ts`). An error that is not
 * Meta's is unclassifiable once bytes may have left, so it is `maybeApplied`:
 * reconciling is safe, sending again is not.
 */
export const classifyKnowledgeFileFailure = (
  error: unknown,
): TemporaryFileFailureClass => {
  if (!isMetaBusinessAgentFailure(error) || error.outcomeUnknown) {
    return "maybeApplied"
  }
  return FAILURE_CLASS_BY_CODE[error.code]
}

export const knowledgeFileRefusalErrorCode = (
  error: unknown,
): TemporaryFileErrorCode =>
  (isMetaBusinessAgentFailure(error)
    ? REFUSAL_ERROR_CODE[error.code]
    : undefined) ?? "accessDenied"

export const createMetaBusinessAgentKnowledgeDestination = (
  gateway: MetaBusinessAgentGateway,
  uploadFile: UploadKnowledgeFile,
): TemporaryFileDestination<MetaBusinessAgentTarget, KnowledgeFileContent> => ({
  ...createMetaBusinessAgentKnowledgeIntake(gateway),
  deliver: async ({ target, file, content }) => {
    if (!file.destinationName) {
      throw new Error(
        "A knowledge file is delivered under its destination name",
      )
    }
    const uploaded = await uploadFile(target, {
      fileName: file.destinationName,
      sizeBytes: Number(file.sizeBytes),
      content,
    })
    return uploaded.id
  },
  classifyFailure: classifyKnowledgeFileFailure,
  refusalErrorCode: knowledgeFileRefusalErrorCode,
})
