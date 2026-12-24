import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { publicListRequest, publicListResponse } from "@/lib/public-api/list"
import { mediaLibraryFileResource, mediaLibraryFolderResource } from "."

export const mediaLibraryFolderPublicResource = mediaLibraryFolderResource.omit(
  { workspaceId: true },
)

export const mediaLibraryFolderListItemPublicResource =
  mediaLibraryFolderPublicResource.extend({ fileCount: z.number() })

export const listMediaLibraryFoldersPublicRequest = publicListRequest

export const listMediaLibraryFoldersPublicResponse = publicListResponse(
  mediaLibraryFolderListItemPublicResource,
)

export const mediaLibraryFilePublicResource = mediaLibraryFileResource
  .omit({ workspaceId: true })
  .extend({
    status: z
      .enum(["processing", "ready", "failed"])
      .describe(
        "`processing`: the server is checking an image or video for the networks and may replace it with a converted copy (`url` and `size` then change); watch `status` until `ready`. `failed`: it cannot be used (see `statusReason`). A post that carries a `processing` file is not held back: if the file is still `processing` when the post goes out, its original is published.",
      ),
    statusReason: z
      .string()
      .nullable()
      .describe(
        "Why a `failed` file failed: `unreadable`, `noVideoStream`, `tooLarge`, `tooLong`, `hdrUnsupported`, `timeout` or `processingFailed`. `timeout` and `processingFailed` may be tried again with `mediaLibrary.retryProcessing`.",
      ),
    width: z.number().int().nullable().describe("Pixels; null until measured."),
    height: z
      .number()
      .int()
      .nullable()
      .describe("Pixels; null until measured."),
    durationMs: z
      .number()
      .int()
      .nullable()
      .describe("Video length in milliseconds; null for images."),
  })

export const mediaLibraryFileListItemPublicResource =
  mediaLibraryFilePublicResource.extend({ url: z.string() })

export const createMediaLibraryFolderPublicRequest = z.object({
  name: z.string().min(1).describe("Folder name."),
})

export const renameMediaLibraryFolderPublicRequest = z.object({
  folderId: zodBigintAsString().describe(
    "Folder id. Get it from `mediaLibrary.listFolders`.",
  ),
  name: z.string().min(1).describe("New folder name."),
})

export const deleteMediaLibraryFolderPublicRequest = z.object({
  folderId: zodBigintAsString().describe(
    "Folder id. Get it from `mediaLibrary.listFolders`.",
  ),
})

export const listMediaLibraryFilesPublicRequest = publicListRequest.extend({
  folderId: zodBigintAsString()
    .nullish()
    .describe(
      "Restrict to files in this folder. Omit for root-level files only.",
    ),
  search: z
    .string()
    .optional()
    .describe("Case-insensitive substring match against the file name."),
  filter: z
    .enum(["all", "recent", "favourite"])
    .optional()
    .describe(
      "`all` and `recent` span every folder (differing only in sort); `favourite` spans every folder and ignores `folderId`. Omit both `filter` and `folderId` to list root-level files only.",
    ),
  fileType: z
    .enum(["image"])
    .optional()
    .describe(
      "Only return files of this kind. `image` keeps files whose MIME type starts with `image/` — use it to find ids for `savedReplies.create` `imageFileIds`.",
    ),
})

export const listMediaLibraryFilesPublicResponse = publicListResponse(
  mediaLibraryFileListItemPublicResource,
)

export const createMediaLibraryUploadUrlPublicRequest = z.object({
  fileName: z.string().min(1).describe("File name for the upload."),
  mimeType: z.string().min(1).describe("File MIME type."),
  size: z
    .number()
    .int()
    .optional()
    .describe(
      "File size in bytes. When given, an empty file or one over `maxBytes` is refused with `mediaLibraryFileInvalid` before you upload it. The server measures the uploaded object when you register it, so this is a courtesy, not a promise.",
    ),
})

export const createMediaLibraryUploadUrlPublicResponse = z.object({
  path: z.string(),
  uploadUrl: z.string(),
  publicUrl: z.string(),
  maxBytes: z
    .number()
    .int()
    .describe("Largest file the Media Library takes, in bytes (50 MB)."),
})

export const getMediaLibraryFilePublicRequest = z.object({
  fileId: zodBigintAsString().describe(
    "File id. Get it from `mediaLibrary.listFiles`.",
  ),
})

export const createMediaLibraryFilePublicRequest = z.object({
  folderId: zodBigintAsString()
    .nullish()
    .describe("Folder to register the file in, or null for root-level."),
  name: z
    .string()
    .describe(
      "Display name of the file including its extension, e.g. `menu.pdf`.",
    ),
  path: z
    .string()
    .describe("Storage path from `mediaLibrary.createUploadUrl`."),
  mimeType: z.string().describe("File MIME type."),
  size: z.number().describe("File size in bytes."),
})

export const retryMediaLibraryFileProcessingPublicRequest = z.object({
  fileId: zodBigintAsString().describe(
    "Id of a `failed` file. Get it from `mediaLibrary.listFiles`.",
  ),
})

export const deleteMediaLibraryFilePublicRequest = z.object({
  fileId: zodBigintAsString().describe(
    "File id. Get it from `mediaLibrary.listFiles`.",
  ),
})

export const setMediaLibraryFavouritePublicRequest = z.object({
  fileId: zodBigintAsString().describe(
    "File id. Get it from `mediaLibrary.listFiles`.",
  ),
  isFavourite: z
    .boolean()
    .describe("Whether the file should be marked favourited."),
})

export const recordMediaLibraryFileAccessPublicRequest = z.object({
  fileId: zodBigintAsString().describe(
    "File id. Get it from `mediaLibrary.listFiles`.",
  ),
})

export const moveMediaLibraryFilesPublicRequest = z.object({
  fileIds: z
    .array(zodBigintAsString())
    .min(1)
    .describe("File ids to move. Get them from `mediaLibrary.listFiles`."),
  folderId: zodBigintAsString()
    .nullish()
    .describe("Destination folder id, or null to move to root-level."),
})
