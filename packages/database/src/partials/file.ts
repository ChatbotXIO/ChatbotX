import { z } from "zod"

/**
 * `adsCampaignCreative` gates the create-ad-wizard's presigned image upload
 * to an ads-specific handler (super-admin only, `ads-campaign/creatives`
 * path prefix) — see `apps/builder/src/lib/upload/handlers.ts`. Its literal
 * value is duplicated (not imported) as
 * `MESSAGING_AD_CREATIVE_UPLOAD_KIND` in `@chatbotx.io/integration-facebook-ads`
 * because `database` cannot depend on that package — the same reason
 * `messagingAdChannelTypes` duplicates `adsEligibleChannelTypes`.
 */
export const uploadTypes = z.enum(["import", "generic", "adsCampaignCreative"])
export type UploadTypes = z.infer<typeof uploadTypes>

export const fileTypes = z.enum(["image", "video", "audio", "gif", "file"])
export type FileType = z.infer<typeof fileTypes>

export const fileContextTypes = z.enum(["import", "generic", "export"])
export type FileContextType = z.infer<typeof fileContextTypes>

export const fileStatuses = z.enum(["pending", "uploaded", "failed"])
export type FileStatus = z.infer<typeof fileStatuses>

export const exportSubTypes = z.enum([
  "contacts",
  "coupons",
  "leaderboardParticipants",
  "channelPostComments",
])
export type ExportSubType = z.infer<typeof exportSubTypes>

/**
 * How long a contact export is kept. The CSV can hold email and phone numbers,
 * so it is not kept forever; the daily sweep deletes the file and its row.
 */
export const CONTACT_EXPORT_RETENTION_DAYS = 7

/**
 * Why a background export ended as `failed`: a closed set, never raw error
 * text, so a user sees a reason-specific message and an API client can branch.
 */
export const exportFailureReasons = z.enum([
  "channelDisconnected",
  "postNotFound",
  "notSupported",
  "rateLimited",
  "failed",
])
export type ExportFailureReason = z.infer<typeof exportFailureReasons>

export const MEDIA_LIBRARY_FILE_INVALID_CODE = "mediaLibraryFileInvalid"

export const mediaLibraryFileInvalidReasons = [
  "notUploaded",
  "empty",
  "tooLarge",
] as const
export type MediaLibraryFileInvalidReason =
  (typeof mediaLibraryFileInvalidReasons)[number]

/** The `data` a caller gets when a file to register in the Media Library cannot be kept. */
export const mediaLibraryFileInvalidDataSchema = z.object({
  reason: z
    .enum(mediaLibraryFileInvalidReasons)
    .describe(
      "`notUploaded`: nothing was uploaded to the path. `empty`: the uploaded file has no bytes. `tooLarge`: it is over 50 MB.",
    ),
})
