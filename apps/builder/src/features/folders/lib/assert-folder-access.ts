import { folderService } from "@chatbotx.io/business"
import type { FolderType } from "@chatbotx.io/database/partials"
import { permissionRequiredException } from "@/lib/auth/permission-required-exception"
import {
  hasFolderTypeAccess,
  type PermissionsInput,
} from "@/lib/auth/permission-routes"

/** Throws unless the member may change folders of `folderType`. */
export async function assertCanManageFolderType(
  permissions: PermissionsInput,
  folderType: FolderType,
): Promise<void> {
  if (!hasFolderTypeAccess(permissions, folderType)) {
    throw await permissionRequiredException()
  }
}

/**
 * Edit and delete name folders by id only, so the types come from the stored
 * rows, read in one query. A missing id is left to the service (it 404s or
 * skips it as before).
 */
export async function assertCanManageFoldersById(props: {
  permissions: PermissionsInput
  workspaceId: string
  ids: string[]
}): Promise<void> {
  const folderTypes = await folderService.listTypesByIds({
    workspaceId: props.workspaceId,
    ids: props.ids,
  })
  for (const folderType of folderTypes) {
    await assertCanManageFolderType(props.permissions, folderType)
  }
}
