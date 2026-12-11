import type {
  SocialContentType,
  SocialProvider,
} from "@chatbotx.io/database/partials"
import {
  COVER_IMAGE_OPTION_KEY,
  coverImageIssue,
  type PostIssue,
  VIDEO_COVER_IMAGE_RULES,
} from "@chatbotx.io/utils/post-publishing"
import { mediaLibraryFileService } from "../media-library-file/service"

/**
 * The uploaded cover image of a target: its `coverMediaFileId` option resolved
 * to a Media Library file of this workspace and checked against what the
 * network documents. `{}` = the target has none (or its network takes none).
 */
export const resolveCoverImage = async (input: {
  contentType: SocialContentType
  options: Record<string, boolean | string | number>
  provider: SocialProvider
  workspaceId: string
}): Promise<{ issue?: PostIssue; path?: string }> => {
  const rule = VIDEO_COVER_IMAGE_RULES[input.provider]?.[input.contentType]
  const id = input.options[COVER_IMAGE_OPTION_KEY]
  if (!rule || typeof id !== "string" || id === "") {
    return {}
  }
  const file = await mediaLibraryFileService.findById({
    id,
    workspaceId: input.workspaceId,
  })
  const invalid = (message: string) => ({
    issue: {
      code: "coverImageInvalid",
      field: "options",
      message,
    } satisfies PostIssue,
  })
  if (!file) {
    return invalid("The cover image was not found in the Media Library.")
  }
  if (file.status !== "ready") {
    return invalid("The cover image is not ready yet or could not be used.")
  }
  const issue = coverImageIssue(rule, file)
  return issue ? { issue } : { path: file.path }
}
