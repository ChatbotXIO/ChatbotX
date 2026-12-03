import type { TemporaryFilePurpose } from "@chatbotx.io/database/partials"
import { isSafeStoragePath } from "@chatbotx.io/filesystem/storage-key"

const TEMPORARY_FILE_STORAGE_PREFIX = "temporary-files"

/** Where every staged file of a workspace is stored, whatever its purpose; also the prefix of the purge's late-PUT sweep. */
export const temporaryFileWorkspacePrefix = (workspaceId: string): string =>
  `${TEMPORARY_FILE_STORAGE_PREFIX}/${workspaceId}/`

/** Where the files of one purpose are stored inside a workspace. */
const temporaryFilePurposePrefix = (
  workspaceId: string,
  purpose: TemporaryFilePurpose,
): string => `${temporaryFileWorkspacePrefix(workspaceId)}${purpose}/`

/** The path segment of a workspace-scoped file, which has no inbox. */
const WORKSPACE_OWNER_SEGMENT = "workspace"

type TemporaryFileStorageOwner = {
  workspaceId: string
  purpose: TemporaryFilePurpose
  /** Null for a workspace-scoped purpose. */
  inboxId: string | null
  fileId: string
}

/**
 * The only place a storage key is built: `temporary-files/<workspaceId>/<purpose>/<inboxId or "workspace">/<fileId>`,
 * from authorized ids and a generated id, never from the client's file name (that
 * goes to a column). Defense in depth: the key is asserted safe and under the
 * purpose's own prefix before anything is presigned for it.
 */
export const buildTemporaryFileStoragePath = (
  owner: TemporaryFileStorageOwner,
): string => {
  const prefix = temporaryFilePurposePrefix(owner.workspaceId, owner.purpose)
  const path = `${prefix}${owner.inboxId ?? WORKSPACE_OWNER_SEGMENT}/${owner.fileId}`
  if (!(isSafeStoragePath(path) && path.startsWith(prefix))) {
    throw new Error("Unsafe temporary file storage path")
  }
  return path
}
