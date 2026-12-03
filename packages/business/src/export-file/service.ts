import { fileRepository } from "@chatbotx.io/database/repositories"
import { uploader } from "@chatbotx.io/filesystem"
import { BaseService } from "../base.service"
import { drainStoredObjects } from "../workspace-lifecycle/purge-batch"

class ExportFileService extends BaseService {
  /**
   * Deletes a workspace's export files of every kind: each stored object
   * first, then its row (see `drainStoredObjects`). The final workspace cascade
   * drops the rows but never the objects, so without this the CSVs (which can
   * hold contact data) would outlive the workspace.
   */
  async purgeWorkspace(input: {
    batchSize?: number
    deadlineAt?: number
    maxBatches?: number
    workspaceId: string
  }): Promise<{ complete: boolean; deleted: number }> {
    return await drainStoredObjects({
      ...input,
      deleteObject: (path) => uploader.deleteObject(path),
      deleteRow: (id, tx) => fileRepository.deleteById({ id }, tx),
      listBatch: (limit, tx) =>
        fileRepository.listWorkspaceExportsBatch(
          { limit, workspaceId: input.workspaceId },
          tx,
        ),
      logLabel: "exportFile.purgeWorkspace",
      objectPath: (file) => file.path,
      table: "File",
    })
  }
}

export const exportFileService = new ExportFileService()
