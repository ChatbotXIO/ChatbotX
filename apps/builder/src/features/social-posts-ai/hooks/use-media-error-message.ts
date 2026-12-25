import { useTranslations } from "next-intl"
import type { MediaJobKind } from "../lib/media-job-memory"

/** Refusals the whole Posts AI area already words. */
const BLOCKED_CODES = new Set(["trialExpired", "workspaceBlocked"])

/** Codes that say nothing about a charge, and read the same for an AI video. */
const AI_VIDEO_SHARED_CODES = new Set([
  "mediaJobInProgress",
  "mediaKindUnavailable",
  "readFailed",
])

/**
 * What the seller reads when an image or video could not be made: one plain
 * sentence for every `errorCode` a media job ends with (the worker's, in
 * `apps/worker/src/post-studio`) and every code `createMedia` is refused with.
 */
export const useMediaErrorMessage = (
  kind?: MediaJobKind,
): ((code: string) => string) => {
  const t = useTranslations()
  const messages: Record<string, string> = {
    creditsExhausted: t("aiPlatform.errors.creditsExhausted"),
    aiDailyLimitReached: t("composer.aiErrors.dailyLimit"),
    contentRejected: t("socialPostsAi.media.errors.contentRejected"),
    imageModelUnavailable: t(
      "socialPostsAi.media.errors.imageModelUnavailable",
    ),
    integrationUnavailable: t(
      "socialPostsAi.media.errors.integrationUnavailable",
    ),
    mediaJobInProgress: t("socialPostsAi.media.errors.mediaJobInProgress"),
    mediaKindUnavailable: t("socialPostsAi.media.errors.mediaKindUnavailable"),
    providerError: t("socialPostsAi.media.errors.providerError"),
    readFailed: t("socialPostsAi.media.errors.readFailed"),
    rateLimited: t("socialPostsAi.media.errors.rateLimited"),
    resultUnknown: t("socialPostsAi.media.errors.resultUnknown"),
    sceneImageInvalid: t("socialPostsAi.media.errors.sceneImageInvalid"),
    sceneImageMissing: t("socialPostsAi.media.errors.sceneImageMissing"),
    timeout: t("socialPostsAi.media.errors.timeout"),
    videoRenderFailed: t("socialPostsAi.media.errors.videoRenderFailed"),
    videoTooLong: t("socialPostsAi.media.errors.videoTooLong"),
    videoUnsupportedOnServer: t(
      "socialPostsAi.media.errors.videoUnsupportedOnServer",
    ),
    workerUnavailable: t("socialPostsAi.media.errors.workerUnavailable"),
  }
  // An AI video is charged by the seller's provider account, so each code says
  // whether a charge may have happened: a code set before the request was
  // accepted (refused, rate limited, bad option) cannot have been charged; one
  // set after it (failed, timed out, lost answer) may have been.
  const aiVideoMessages: Record<string, string> = {
    aiVideoDailyLimit: t("socialPostsAi.aiVideo.errors.aiVideoDailyLimit"),
    aiVideoDisabled: t("socialPostsAi.aiVideo.errors.aiVideoDisabled"),
    aiVideoNotConnected: t("socialPostsAi.aiVideo.errors.aiVideoNotConnected"),
    integrationUnavailable: t(
      "socialPostsAi.aiVideo.errors.integrationUnavailable",
    ),
    rateLimited: t("socialPostsAi.aiVideo.errors.rateLimited"),
    internalError: t("socialPostsAi.aiVideo.errors.unknown"),
    resultUnknown: t("socialPostsAi.aiVideo.errors.resultUnknown"),
    videoAccountOverdue: t("socialPostsAi.aiVideo.errors.videoAccountOverdue"),
    videoContentRejected: t(
      "socialPostsAi.aiVideo.errors.videoContentRejected",
    ),
    videoDownloadFailed: t("socialPostsAi.aiVideo.errors.videoDownloadFailed"),
    videoFailed: t("socialPostsAi.aiVideo.errors.videoFailed"),
    videoModelNotOpen: t("socialPostsAi.aiVideo.errors.videoModelNotOpen"),
    videoOptionUnsupported: t(
      "socialPostsAi.aiVideo.errors.videoOptionUnsupported",
    ),
    videoQuotaExceeded: t("socialPostsAi.aiVideo.errors.videoQuotaExceeded"),
    videoReferenceImageInvalid: t(
      "socialPostsAi.aiVideo.errors.videoReferenceImageInvalid",
    ),
    videoReferenceImageMissing: t(
      "socialPostsAi.aiVideo.errors.videoReferenceImageMissing",
    ),
    videoRealFaceRejected: t(
      "socialPostsAi.aiVideo.errors.videoRealFaceRejected",
    ),
    videoRejected: t("socialPostsAi.aiVideo.errors.videoRejected"),
    videoStartImageInvalid: t(
      "socialPostsAi.aiVideo.errors.videoStartImageInvalid",
    ),
    videoStartImageMissing: t(
      "socialPostsAi.aiVideo.errors.videoStartImageMissing",
    ),
    videoTimeout: t("socialPostsAi.aiVideo.errors.videoTimeout"),
    workerUnavailable: t("socialPostsAi.aiVideo.errors.workerUnavailable"),
  }
  return (code) => {
    if (kind === "aiVideo") {
      if (code in aiVideoMessages) {
        return aiVideoMessages[code]
      }
      if (AI_VIDEO_SHARED_CODES.has(code)) {
        return messages[code]
      }
      // Any other code on an AI video may come after the request was accepted.
      return BLOCKED_CODES.has(code)
        ? t("composer.aiErrors.blocked")
        : t("socialPostsAi.aiVideo.errors.unknown")
    }
    if (code in messages) {
      return messages[code]
    }
    return BLOCKED_CODES.has(code)
      ? t("composer.aiErrors.blocked")
      : t("socialPostsAi.media.errors.generic")
  }
}
