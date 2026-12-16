import {
  enabledContentTypes,
  type PostIssueCode,
  ruleFor,
} from "./post-publishing"
import type { SocialProvider } from "./social-account"

export type PostReviewIssue = {
  code: "channelUnsupported" | "mediaRequired" | "missingFact" | "tooLong"
  destinationId: string | null
  detail: string
}

const TOO_LONG_CODES: readonly PostIssueCode[] = [
  "textTooLong",
  "partTextTooLong",
]
const MEDIA_COUNT_CODES: readonly PostIssueCode[] = [
  "mediaTooFew",
  "contentTypeNotSupported",
]
const UNSUPPORTED_CODES: readonly PostIssueCode[] = [
  "contentTypeNotSupported",
  "contentTypeDisabled",
  "mediaKindNotAllowed",
  "mediaFormatNotSupported",
  "mediaTooMany",
  "mediaTooLarge",
  "mediaTooShort",
  "mediaTooLong",
  "mediaResolutionTooLow",
  "mediaAspectRatioNotSupported",
  "mediaProcessingFailed",
  "destinationNotFound",
  "destinationInactive",
  "accountNeedsReauth",
  "accountDisconnected",
  "inboxDisconnected",
  "inboxNeedsReconnect",
  "publishPermissionMissing",
]

/** Whether a network offers any content type that carries an image, read from the rules table. */
export const acceptsImages = (provider: SocialProvider): boolean =>
  enabledContentTypes(provider).some((contentType) =>
    ruleFor(provider, contentType)?.media.some((rule) => rule.kind === "image"),
  )

/** Whether a network offers any content type that carries a video. */
const acceptsVideo = (provider: SocialProvider): boolean =>
  enabledContentTypes(provider).some((contentType) =>
    ruleFor(provider, contentType)?.media.some((rule) => rule.kind === "video"),
  )

/** A network that takes a video and no image: a post for it needs a video (read from the rules table, never a network's name). */
export const isVideoOnly = (provider: SocialProvider): boolean =>
  acceptsVideo(provider) && !acceptsImages(provider)

/** One destination of a preview: what the review reads from it. */
export type PostReviewTarget = {
  destinationId: string
  issues: readonly { code: string; message: string }[]
  mediaCount: number
  provider: SocialProvider
}

const isIn = (codes: readonly string[], code: string): boolean =>
  codes.includes(code)

/** The review's kind of a publishing issue, or `null` when the review does not show it. */
const reviewCodeOf = (
  code: string,
  target: PostReviewTarget,
): PostReviewIssue["code"] | null => {
  if (isIn(TOO_LONG_CODES, code)) {
    return "tooLong"
  }
  if (target.mediaCount === 0 && isIn(MEDIA_COUNT_CODES, code)) {
    return acceptsImages(target.provider)
      ? "mediaRequired"
      : "channelUnsupported"
  }
  return isIn(UNSUPPORTED_CODES, code) ? "channelUnsupported" : null
}

/**
 * The preview's issues of each destination, in the review's kinds: `tooLong`,
 * `mediaRequired` (no files and the network takes images) and
 * `channelUnsupported` (also no files on a network that takes only videos).
 * Others (options, schedule) are not a review matter.
 * The one rule behind `reviewDraft` and the composer's per-destination fixes.
 */
export const reviewIssuesOf = (
  preview: readonly PostReviewTarget[],
): PostReviewIssue[] =>
  preview.flatMap((target) =>
    target.issues.flatMap((issue) => {
      const code = reviewCodeOf(issue.code, target)
      return code
        ? [{ code, destinationId: target.destinationId, detail: issue.message }]
        : []
    }),
  )
