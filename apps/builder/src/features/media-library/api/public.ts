import {
  mediaLibraryFileService,
  mediaLibraryService,
} from "@chatbotx.io/business"
import { MEDIA_LIBRARY_FILE_INVALID_CODE } from "@chatbotx.io/database/partials"
import {
  mediaLibraryFileInvalid,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnRetryingMediaProcessing,
} from "@/lib/orpc/orpc-error-helper"
import { paginateInMemory } from "@/lib/public-api/list"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  createMediaLibraryFilePublicRequest,
  createMediaLibraryFolderPublicRequest,
  createMediaLibraryUploadUrlPublicRequest,
  createMediaLibraryUploadUrlPublicResponse,
  deleteMediaLibraryFilePublicRequest,
  deleteMediaLibraryFolderPublicRequest,
  getMediaLibraryFilePublicRequest,
  listMediaLibraryFilesPublicRequest,
  listMediaLibraryFilesPublicResponse,
  listMediaLibraryFoldersPublicRequest,
  listMediaLibraryFoldersPublicResponse,
  mediaLibraryFileListItemPublicResource,
  mediaLibraryFolderPublicResource,
  moveMediaLibraryFilesPublicRequest,
  recordMediaLibraryFileAccessPublicRequest,
  renameMediaLibraryFolderPublicRequest,
  retryMediaLibraryFileProcessingPublicRequest,
  setMediaLibraryFavouritePublicRequest,
} from "../schema/public"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("media")

const tags = ["Media Library"]

export const mediaLibraryPublicRouter = {
  listFolders: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/media-library/folders",
      summary: "List media library folders",
      description:
        "Use this to find folder ids before listing its files with `mediaLibrary.listFiles` or moving files into it with `mediaLibrary.moveFiles`. Returns folders in this workspace.",
      tags,
    })
    .input(listMediaLibraryFoldersPublicRequest)
    .output(listMediaLibraryFoldersPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => {
      const folders = await mediaLibraryService.listFolders({
        workspaceId: context.workspace.id,
      })
      return paginateInMemory(folders, {
        page: input.page,
        perPage: input.perPage,
      })
    }),

  createFolder: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/media-library/folders",
      summary: "Create media library folder",
      description:
        "Adds a folder to organize media library files. Use `mediaLibrary.listFolders` first to avoid duplicating an existing folder.",
      successStatus: 201,
      tags,
    })
    .input(createMediaLibraryFolderPublicRequest)
    .output(mediaLibraryFolderPublicResource)
    .errors(possibleErrorsOnCreatingResource)
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.createFolder({
          workspaceId: context.workspace.id,
          name: input.name,
        }),
    ),

  renameFolder: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/media-library/folders/{folderId}",
      summary: "Rename media library folder",
      description:
        "Changes a folder's display name without moving its files. Use `mediaLibrary.listFolders` to find its id first.",
      successStatus: 204,
      tags,
    })
    .input(renameMediaLibraryFolderPublicRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await mediaLibraryService.renameFolder({
        workspaceId: context.workspace.id,
        folderId: input.folderId,
        name: input.name,
      })
    }),

  deleteFolder: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/media-library/folders/{folderId}",
      summary: "Delete media library folder and all its files",
      description:
        "Permanently deletes a folder and every file inside it, including their storage objects. Use `mediaLibrary.moveFiles` first to preserve files by moving them out.",
      successStatus: 204,
      tags,
    })
    .input(deleteMediaLibraryFolderPublicRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await mediaLibraryService.deleteFolder({
        workspaceId: context.workspace.id,
        folderId: input.folderId,
      })
    }),

  createUploadUrl: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/media-library/files/upload-url",
      summary: "Create presigned upload URL for media library file",
      description:
        "Returns a storage `path` and a presigned `uploadUrl` (a 5-minute PUT URL). PUT the file bytes to `uploadUrl`, then pass the same `path` to POST /v1/media-library/files to register the file. Files are at most `maxBytes` (50 MB); pass `size` to be refused before uploading.",
      successStatus: 201,
      tags,
    })
    .input(createMediaLibraryUploadUrlPublicRequest)
    .output(createMediaLibraryUploadUrlPublicResponse)
    .errors({
      ...possibleErrorsOnCreatingResource,
      [MEDIA_LIBRARY_FILE_INVALID_CODE]: mediaLibraryFileInvalid,
    })
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.presignUpload({
          workspaceId: context.workspace.id,
          fileName: input.fileName,
          mimeType: input.mimeType,
          size: input.size,
        }),
    ),

  listFiles: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/media-library/files",
      summary: "List media library files",
      description:
        "Use this to find file ids before inspecting one with `mediaLibrary.getFile` or attaching one to a message. Returns files in this workspace.",
      tags,
    })
    .input(listMediaLibraryFilesPublicRequest)
    .output(listMediaLibraryFilesPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await mediaLibraryFileService.list({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  getFile: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/media-library/files/{fileId}",
      summary: "Get media library file",
      description:
        "Returns one file's metadata (path, mime type, size). Use `mediaLibrary.listFiles` to find its id first.",
      tags,
    })
    .input(getMediaLibraryFilePublicRequest)
    .output(mediaLibraryFileListItemPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.findFile({
          workspaceId: context.workspace.id,
          fileId: input.fileId,
        }),
    ),

  createFile: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/media-library/files",
      summary: "Register uploaded file in media library",
      description:
        'Registers a file already uploaded to the storage path from `mediaLibrary.createUploadUrl`, making it appear in `mediaLibrary.listFiles`. A file declared as a JPEG, PNG, GIF, WebP, MP4, QuickTime or WebM must start with that format\'s own bytes: the `mimeType` and the extension are not trusted, and a file whose content is another type answers 422 and is deleted. The server measures the stored object: a missing, empty or over-50 MB file answers `mediaLibraryFileInvalid` (422, `data.reason`: `notUploaded`, `empty`, `tooLarge`), and the registered `size` is the measured one. An image or video is returned with `status: "processing"`: the server checks it for Instagram, TikTok and Facebook and may replace it with a converted copy (watch `status` with `mediaLibrary.getFile` until `ready`).',
      successStatus: 201,
      tags,
    })
    .input(createMediaLibraryFilePublicRequest)
    .output(mediaLibraryFileListItemPublicResource)
    .errors({
      ...possibleErrorsOnCreatingResource,
      [MEDIA_LIBRARY_FILE_INVALID_CODE]: mediaLibraryFileInvalid,
    })
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.createFile(
          { ...input, workspaceId: context.workspace.id },
          { verifyContent: true },
        ),
    ),

  retryProcessing: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/media-library/files/{fileId}/retry-processing",
      summary: "Retry media file optimization",
      description:
        "Images and videos are checked and, when a network would refuse them (HEVC, over 60 fps, variable frame rate, a large PNG, too wide), converted in the background: `status` is `processing`, then `ready` or `failed`. This starts a `failed` file again when its `statusReason` is `timeout` or `processingFailed`; any other reason is the file's own fault and answers 409 `mediaNotRetryable` (upload another file). A file that is `processing` or `ready` is returned as it is. Poll `mediaLibrary.getFile` for the new status.",
      tags,
    })
    .input(retryMediaLibraryFileProcessingPublicRequest)
    .output(mediaLibraryFileListItemPublicResource)
    .errors(possibleErrorsOnRetryingMediaProcessing)
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.retryProcessing({
          workspaceId: context.workspace.id,
          fileId: input.fileId,
        }),
    ),

  deleteFile: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/media-library/files/{fileId}",
      summary: "Delete media library file and its storage object",
      description:
        "Permanently deletes a file's metadata and its underlying storage object. Use `mediaLibrary.listFiles` to find its id first.",
      successStatus: 204,
      tags,
    })
    .input(deleteMediaLibraryFilePublicRequest)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await mediaLibraryService.deleteFile({
        workspaceId: context.workspace.id,
        fileId: input.fileId,
      })
    }),

  setFavourite: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/media-library/files/{fileId}/favourite",
      summary: "Set media library file favourite status",
      description:
        "Marks a file as favourited or not, without changing its other metadata.",
      tags,
    })
    .input(setMediaLibraryFavouritePublicRequest)
    .output(mediaLibraryFileListItemPublicResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await mediaLibraryService.setFavourite({
          workspaceId: context.workspace.id,
          fileId: input.fileId,
          isFavourite: input.isFavourite,
        }),
    ),

  recordAccess: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/media-library/files/{fileId}/access",
      summary: "Record media file access",
      description:
        "Records that a file was viewed or used, updating its last-accessed timestamp for sorting/cleanup purposes.",
      successStatus: 204,
      tags,
    })
    .input(recordMediaLibraryFileAccessPublicRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await mediaLibraryService.recordFileAccess({
        workspaceId: context.workspace.id,
        fileId: input.fileId,
      })
    }),

  moveFiles: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/media-library/files/move",
      summary: "Move media library files to another folder",
      description:
        "Moves the given files into a different folder, or to no folder if `folderId` is null.",
      successStatus: 204,
      tags,
    })
    .input(moveMediaLibraryFilesPublicRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      await mediaLibraryService.moveFiles({
        workspaceId: context.workspace.id,
        fileIds: input.fileIds,
        folderId: input.folderId,
      })
    }),
}
