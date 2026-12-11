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

/**
 * The preview's issues of each destination, in the review's kinds: `tooLong`,
 * `mediaRequired` (no files and the network takes images) and
 * `channelUnsupported`. Others (options, schedule) are not a review matter.
 * The one rule behind `reviewDraft` and the composer's per-destination fixes.
 */
export const reviewIssuesOf = (
  preview: readonly PostReviewTarget[],
): PostReviewIssue[] => {
  const issues: PostReviewIssue[] = []
  for (const target of preview) {
    const hasMedia = target.mediaCount > 0
    for (const issue of target.issues) {
      if (isIn(TOO_LONG_CODES, issue.code)) {
        issues.push({
          code: "tooLong",
          destinationId: target.destinationId,
          detail: issue.message,
        })
      } else if (
        !hasMedia &&
        isIn(MEDIA_COUNT_CODES, issue.code) &&
        acceptsImages(target.provider)
      ) {
        issues.push({
          code: "mediaRequired",
          destinationId: target.destinationId,
          detail: issue.message,
        })
      } else if (isIn(UNSUPPORTED_CODES, issue.code)) {
        issues.push({
          code: "channelUnsupported",
          destinationId: target.destinationId,
          detail: issue.message,
        })
      }
    }
  }
  return issues
}
