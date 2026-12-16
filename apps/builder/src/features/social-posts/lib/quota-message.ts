import {
  type SocialPublishErrorCategory,
  socialPublishErrorCategories,
} from "@chatbotx.io/utils/social-publisher"
import { ORPCError } from "@orpc/client"

/** Refusals of a post action that have a translated text, by message key. */
const REFUSAL_TEXT_KEYS = {
  postMessageQuotaExceeded: "composer.postMessageQuotaExceeded",
  socialPostKeyConflict: "composer.alreadySaved",
} as const

/** Failure codes the server stores that have a translated text, by message key. */
const FAILURE_TEXT_KEYS = {
  missedSchedule: "composer.failure.missedSchedule",
  postMessageQuotaExceeded: "composer.postMessageQuotaExceeded",
  removalPermissionMissing: "composer.removalPermissionMissing",
  removalQueueFailed: "composer.removalQueueFailed",
} as const

type FailureTextCode = keyof typeof FAILURE_TEXT_KEYS

type FailureMeaningKey =
  | "composer.failure.content"
  | "composer.failure.limited"
  | "composer.failure.other"
  | "composer.failure.reconnect"

type Translate = (
  key:
    | "composer.failure.needsReview"
    | "composer.failure.removal"
    | "composer.failure.retrying"
    | FailureMeaningKey
    | "composer.connectionLost"
    | (typeof FAILURE_TEXT_KEYS)[FailureTextCode]
    | (typeof REFUSAL_TEXT_KEYS)[keyof typeof REFUSAL_TEXT_KEYS],
) => string

const hasTranslatedText = (
  code: string | null | undefined,
): code is FailureTextCode =>
  code !== null && code !== undefined && Object.hasOwn(FAILURE_TEXT_KEYS, code)

const isTranslatedRefusal = (
  code: string,
): code is keyof typeof REFUSAL_TEXT_KEYS =>
  Object.hasOwn(REFUSAL_TEXT_KEYS, code)

/** The toast text of a failed post action: translated for the known refusals and a lost connection, else the server message. */
export const postActionErrorMessage = (error: Error, t: Translate): string => {
  if (!(error instanceof ORPCError)) {
    return t("composer.connectionLost")
  }
  return isTranslatedRefusal(error.code)
    ? t(REFUSAL_TEXT_KEYS[error.code])
    : error.message
}

/** What a stored failure means for the person, by the category the network's answer was given. */
const CATEGORY_TEXT_KEYS: Record<
  SocialPublishErrorCategory,
  FailureMeaningKey
> = {
  accountRestricted: "composer.failure.limited",
  authFailed: "composer.failure.reconnect",
  mediaInvalid: "composer.failure.content",
  networkError: "composer.failure.other",
  notFound: "composer.failure.other",
  payloadInvalid: "composer.failure.content",
  permissionDenied: "composer.failure.reconnect",
  quotaExceeded: "composer.failure.limited",
  rateLimited: "composer.failure.limited",
  unknown: "composer.failure.other",
}

/**
 * Why a destination or part is not out: a sentence in the person's language,
 * and the network's own words as `detail` (it answers in English) when they
 * say more than the sentence does.
 */
export const failureText = (
  failure: {
    errorCategory?: string | null
    errorCode?: string | null
    errorMessage?: string | null
    status?: string
  },
  t: Translate,
): { detail: string | null; text: string } | null => {
  if (!(failure.errorCode || failure.errorMessage)) {
    return null
  }
  if (hasTranslatedText(failure.errorCode)) {
    return { detail: null, text: t(FAILURE_TEXT_KEYS[failure.errorCode]) }
  }
  if (failure.status === "needsReview") {
    return { detail: null, text: t("composer.failure.needsReview") }
  }
  const detail = failure.errorMessage ?? null
  if (failure.status === "published") {
    // It is out: what failed is taking it down.
    return { detail, text: t("composer.failure.removal") }
  }
  if (failure.status === "pending") {
    return { detail, text: t("composer.failure.retrying") }
  }
  const category = socialPublishErrorCategories.safeParse(failure.errorCategory)
  return {
    detail,
    text: t(CATEGORY_TEXT_KEYS[category.data ?? "unknown"]),
  }
}
