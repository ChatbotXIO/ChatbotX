import type { DatabaseClient } from "@chatbotx.io/database/client"
import { socialPostAiSeriesRepository } from "@chatbotx.io/database/repositories"
import { conflictException } from "../errors"

export const SOCIAL_POST_AI_SERIES_TEMPLATE_CODE =
  "socialPostIsAiSeriesTemplate"

/** The 409 for a post that is an AI series' template: it is managed through the AI series operations only. */
export const aiSeriesTemplateException = () =>
  conflictException(
    "This post is the template of an AI series: it only holds the series' destinations. Change them, or pause, resume or end the series, with the AI series operations",
    SOCIAL_POST_AI_SERIES_TEMPLATE_CODE,
  )

/**
 * Edit, delete, duplicate and publish of a post go through this, so an AI
 * series' template cannot be deleted (which would delete the series with it)
 * or published. `aiSeriesService` changes its own template through
 * `socialPostService.updateTemplateDestinations`, which does not use it.
 *
 * The template stays undeletable after the series ends, on purpose:
 * `SocialPostRecurrence.socialPostId` and `SocialPostRecurrenceOccurrence.recurrenceId`
 * both cascade, so deleting it would delete the series and its whole run
 * history. It stays hidden from every list, and workspace purge removes it.
 */
export const assertNotAiSeriesTemplate = async (
  input: { socialPostId: string; workspaceId: string },
  tx?: DatabaseClient,
): Promise<void> => {
  if (await socialPostAiSeriesRepository.isTemplate(input, tx)) {
    throw aiSeriesTemplateException()
  }
}
