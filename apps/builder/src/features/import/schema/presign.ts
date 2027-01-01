import { importTypes, uploadTypes } from "@chatbotx.io/database/partials"
import { isSafeStoragePath } from "@chatbotx.io/filesystem/storage-key"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const presignImportUploadRequest = z.object({
  type: uploadTypes,
  subType: z.union([
    importTypes,
    z.literal("file"),
    z.literal("generic"),
    // Ads-campaign creative image upload — see `uploadTypes.enum.adsCampaignCreative`
    // and `apps/builder/src/lib/upload/handlers.ts`.
    z.literal("adsCampaignCreative"),
  ]),
  workspaceId: zodBigintAsString().optional(),
  path: z
    .string()
    .min(1)
    .max(255)
    // Rejects traversal (literal or percent-encoded), absolute paths and
    // encoded separators (empty first segment); see `isSafeStoragePath`.
    .refine(isSafeStoragePath, { message: "Invalid path" })
    .optional(),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255),
})
export type PresignImportUploadRequest = z.infer<
  typeof presignImportUploadRequest
>

export const presignImportUploadResponse = z.object({
  fileId: zodBigintAsString(),
  presignedPostUrl: z.string().url(),
  publicUrl: z.string().url(),
  path: z.string(),
  // Sent with the PUT: the upload link accepts only this `Content-Type`.
  headers: z.object({ "Content-Type": z.string() }),
})
export type PresignImportUploadResponse = z.infer<
  typeof presignImportUploadResponse
>
