import { reviewIssuesOf } from "@chatbotx.io/utils/post-review"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { socialPostService } from "../social-post/service"
import type {
  SocialMediaInput,
  SocialPostIssue,
  SocialPostTargetInput,
} from "../social-post/types"

/** Model calls `fitAndCheck` may make: one per channel type over its limit, at most this many. */
export const MAX_FIT_CALLS = 4

/** A post before it is saved: the shared files and text, and one target per destination. */
export type Draft = {
  linkUrl: string | null
  shared: SocialMediaInput[]
  targets: SocialPostTargetInput[]
  text: string
}

/** One version cut down to `limit` characters by the model, or `null` when the model gave no text. */
export type FitVariant = (input: {
  limit: number
  provider: SocialProvider
  signal: AbortSignal
  text: string
}) => Promise<string | null>

/**
 * Checks the draft against every destination's rules in one `preview`. A
 * version over its limit is sent to the model once to be shortened (one call
 * per channel type); it is checked again and what is still wrong is returned
 * as issues. A text is never cut mid-sentence. The destinations' option
 * defaults come from the same preview (the rules table's `optionsSchema`).
 */
export async function fitAndCheck(props: {
  draft: Draft
  ops: { fitVariant: FitVariant }
  providerOf: ReadonlyMap<string, SocialProvider>
  signal: AbortSignal
  workspaceId: string
}): Promise<{ draft: Draft; issues: SocialPostIssue[] }> {
  const { workspaceId } = props
  const content = (draft: Draft) => ({
    linkUrl: draft.linkUrl,
    media: draft.shared,
    targets: draft.targets,
    text: draft.text,
  })
  let { draft } = props
  let preview = await socialPostService.preview({
    content: content(draft),
    workspaceId,
  })
  const tooLong = new Set(
    reviewIssuesOf(preview).flatMap((issue) =>
      issue.code === "tooLong" && issue.destinationId
        ? [issue.destinationId]
        : [],
    ),
  )
  if (tooLong.size > 0) {
    const limitOf = new Map(
      preview.map((target) => [target.destinationId, target.maxCharacters]),
    )
    const fitted = new Map<string, string | null>()
    for (const target of draft.targets) {
      const provider = props.providerOf.get(target.destinationId)
      const limit = limitOf.get(target.destinationId)
      const key = `${provider}\n${target.text}`
      if (
        tooLong.has(target.destinationId) &&
        provider &&
        limit &&
        target.text &&
        !fitted.has(key)
      ) {
        fitted.set(
          key,
          await props.ops.fitVariant({
            limit,
            provider,
            signal: props.signal,
            text: target.text,
          }),
        )
      }
    }
    draft = {
      ...draft,
      targets: draft.targets.map((target) => {
        const provider = props.providerOf.get(target.destinationId)
        const shorter = fitted.get(`${provider}\n${target.text}`)
        return shorter ? { ...target, text: shorter } : target
      }),
    }
    preview = await socialPostService.preview({
      content: content(draft),
      workspaceId,
    })
  }
  const optionsOf = new Map(
    preview.map((target) => [target.destinationId, target.options] as const),
  )
  return {
    draft: {
      ...draft,
      targets: draft.targets.map((target) => ({
        ...target,
        options: optionsOf.get(target.destinationId),
      })),
    },
    issues: preview.flatMap((target) => target.issues),
  }
}
