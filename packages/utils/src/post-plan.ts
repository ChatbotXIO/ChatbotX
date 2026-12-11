import type { PostIdea } from "./post-idea"
import type { PostPlanFormat } from "./post-plan-format"
import { enabledContentTypes, ruleFor } from "./post-publishing"
import { isVideoOnly } from "./post-review"
import type { PlanSlot } from "./posting-slots"
import type { SocialProvider } from "./social-account"
import type { SocialMediaKind } from "./social-post"

/** One planned post as the AI proposes it: where it goes in time, what it is made of, and the idea. */
export type PostPlanSuggestion = PlanSlot & {
  format: PostPlanFormat
  idea: PostIdea
}

/** A content type of `provider` that carries `count` or more files of `kind`. */
const carries = (
  provider: SocialProvider,
  kind: SocialMediaKind,
  count: number,
): boolean =>
  enabledContentTypes(provider).some((contentType) => {
    const rule = ruleFor(provider, contentType)
    return (
      rule !== undefined &&
      rule.maxMedia >= count &&
      rule.media.some((media) => media.kind === kind)
    )
  })

/**
 * The formats every one of `providers` can publish, read from the publishing
 * rules (never from a channel's name). A destination that takes only video
 * makes the whole plan video; with nothing in common the plan is images.
 */
export const planFormatsFor = (
  providers: readonly SocialProvider[],
): PostPlanFormat[] => {
  if (providers.some((provider) => isVideoOnly(provider))) {
    return ["video"]
  }
  const every = (kind: SocialMediaKind, count: number): boolean =>
    providers.every((provider) => carries(provider, kind, count))
  const formats: PostPlanFormat[] = [
    ...(every("image", 1) ? (["image"] as const) : []),
    ...(every("image", 2) ? (["carousel"] as const) : []),
    ...(every("video", 1) ? (["video"] as const) : []),
  ]
  return formats.length > 0 ? formats : ["image"]
}

/** `count` formats taken in turn from `formats`: with two or more, never more than two in a row. */
export const assignPlanFormats = (
  formats: readonly PostPlanFormat[],
  count: number,
): PostPlanFormat[] =>
  Array.from({ length: count }, (_, index) => formats[index % formats.length])
