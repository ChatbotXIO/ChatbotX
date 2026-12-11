import { socialPostAiStudioRepository } from "@chatbotx.io/database/repositories"
import {
  MAX_AI_STUDIO_BYTES,
  readAiStudio,
  type SocialPostAiStudio,
  type SocialPostAiStudioPatch,
} from "@chatbotx.io/utils/post-ai-studio"
import { BaseService } from "../base.service"
import {
  conflictException,
  notFoundException,
  validationException,
} from "../errors"
import { assertNotAiSeriesTemplate } from "./ai-series-template"

export const SOCIAL_POST_AI_STUDIO_NOT_DRAFT_CODE = "socialPostNotDraft"

/**
 * `SocialPost.aiStudio`: what the Posts AI screens keep about a draft (the
 * guided flow's step and choices, the sentence it was written from, its
 * product and image job, the "AI-filled" mark), so a half-made post opens the
 * same anywhere. It is cleared when the post leaves `draft`
 * (`setPostScheduleStatus` / `setPostStatus`).
 */
class SocialPostAiStudioService extends BaseService {
  /**
   * Applies `patch` (a key left out stays, `null` removes it) in one statement
   * that merges into the stored state, so two screens writing different keys
   * never lose each other's. Each key was checked by the patch schema at the
   * API boundary, and the keys are independent, so the merge needs no second
   * parse. Only a draft keeps state: removing keys from any other post is a
   * no-op, setting one is 409 `socialPostNotDraft`. The result must stay under
   * {@link MAX_AI_STUDIO_BYTES} (422 otherwise). The template of an AI series
   * is refused like for every other change of a post.
   */
  async update(input: {
    id: string
    patch: SocialPostAiStudioPatch
    workspaceId: string
  }): Promise<{ aiStudio: SocialPostAiStudio | null }> {
    const { id, patch, workspaceId } = input
    const { expectGuidedSavedAt, expectJobIds, ...keys } = patch
    const set: Record<string, unknown> = {}
    const removed: string[] = []
    for (const [key, value] of Object.entries(keys)) {
      if (value === null) {
        removed.push(key)
      } else if (value !== undefined) {
        set[key] = value
      }
    }
    // Only `guided: null` is conditional; a conditional removal never removes it unconditionally.
    const guardedGuided =
      expectGuidedSavedAt !== undefined && removed.includes("guided")
    // A job id removal that names the id it expects is conditional on it.
    const removedIf: Record<string, string> = {}
    for (const [key, expected] of Object.entries(expectJobIds ?? {})) {
      if (expected !== undefined && removed.includes(key)) {
        removedIf[key] = expected
      }
    }
    await assertNotAiSeriesTemplate({ socialPostId: id, workspaceId })
    const outcome = await socialPostAiStudioRepository.change({
      guidedSavedAt: guardedGuided ? expectGuidedSavedAt : undefined,
      id,
      maxBytes: MAX_AI_STUDIO_BYTES,
      removed: removed.filter(
        (key) => !(key in removedIf || (guardedGuided && key === "guided")),
      ),
      removedIf,
      set,
      workspaceId,
    })
    switch (outcome.kind) {
      case "changed":
        return { aiStudio: readAiStudio(outcome.aiStudio) }
      case "notFound":
        throw notFoundException("Post not found")
      case "tooLarge":
        throw validationException(
          "aiStudio",
          "The AI studio state is too large",
          {
            maxBytes: MAX_AI_STUDIO_BYTES,
          },
        )
      case "notDraft":
        if (Object.keys(set).length > 0) {
          throw conflictException(
            "Only a draft keeps AI studio state",
            SOCIAL_POST_AI_STUDIO_NOT_DRAFT_CODE,
          )
        }
        return { aiStudio: null }
      default:
        return outcome satisfies never
    }
  }
}

export const socialPostAiStudioService = new SocialPostAiStudioService()
