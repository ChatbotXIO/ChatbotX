import {
  mediaLibraryFileService,
  mediaLibraryService,
} from "@chatbotx.io/business"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  createFileRequest,
  createFolderRequest,
  createFolderResponse,
  deleteFileRequest,
  deleteFolderRequest,
  getFileRequest,
  listFilesRequest,
  listFilesResponse,
  listFoldersRequest,
  listFoldersResponse,
  mediaLibraryFileResource,
  renameFolderRequest,
  retryFileProcessingRequest,
  toggleFavouriteRequest,
} from "../schema"

export const mediaLibraryAuthenticatedAPI = {
  listMediaLibraryFolders: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/media-library/folders",
      summary: "List media library folders",
      tags: ["Media Library"],
    })
    .input(listFoldersRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listFoldersResponse)
    .handler(async ({ input }) => ({
      data: await mediaLibraryService.listFolders({
        workspaceId: input.workspaceId,
      }),
    })),

  createMediaLibraryFolder: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/media-library/folders",
      summary: "Create media library folder",
      tags: ["Media Library"],
    })
    .input(createFolderRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(createFolderResponse)
    .handler(async ({ input }) => mediaLibraryService.createFolder(input)),

  renameMediaLibraryFolder: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/media-library/folders/{folderId}",
      summary: "Rename media library folder",
      tags: ["Media Library"],
    })
    .input(renameFolderRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ input }) => mediaLibraryService.renameFolder(input)),

  deleteMediaLibraryFolder: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/media-library/folders/{folderId}",
      summary: "Delete media library folder and all its files from S3",
      tags: ["Media Library"],
    })
    .input(deleteFolderRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ input }) => mediaLibraryService.deleteFolder(input)),

  listMediaLibraryFiles: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/media-library/files",
      summary: "List media library files",
      tags: ["Media Library"],
    })
    .input(listFilesRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listFilesResponse)
    .handler(async ({ input }) => mediaLibraryFileService.list(input)),

  createMediaLibraryFile: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/media-library/files",
      summary: "Register an uploaded file in the media library",
      tags: ["Media Library"],
    })
    .input(createFileRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(mediaLibraryFileResource)
    .handler(async ({ input }) =>
      mediaLibraryService.createFile(input, { verifyContent: true }),
    ),

  deleteMediaLibraryFile: authorizedAPI
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/media-library/files/{fileId}",
      summary: "Delete a media library file and its S3 object",
      tags: ["Media Library"],
    })
    .input(deleteFileRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ input }) => mediaLibraryService.deleteFile(input)),

  getMediaLibraryFile: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/media-library/files/{fileId}",
      summary: "Get one media library file",
      tags: ["Media Library"],
    })
    .input(getFileRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(mediaLibraryFileResource.extend({ url: z.string() }))
    .handler(async ({ input }) => mediaLibraryService.findFile(input)),

  retryMediaLibraryFileProcessing: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/media-library/files/{fileId}/retry-processing",
      summary: "Retry media file optimization",
      tags: ["Media Library"],
    })
    .input(retryFileProcessingRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(mediaLibraryFileResource)
    .handler(async ({ input }) => mediaLibraryService.retryProcessing(input)),

  toggleMediaLibraryFavourite: authorizedAPI
    .route({
      method: "PATCH",
      path: "/workspaces/{workspaceId}/media-library/files/{fileId}/favourite",
      summary: "Toggle file favourite status",
      tags: ["Media Library"],
    })
    .input(toggleFavouriteRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .handler(async ({ input }) => mediaLibraryService.toggleFavourite(input)),
}
