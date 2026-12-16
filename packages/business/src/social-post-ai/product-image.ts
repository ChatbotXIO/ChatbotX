import { toLogSafeError } from "@chatbotx.io/logger"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import type { MediaImportSession } from "../social-post/media"
import type { SocialMediaInput } from "../social-post/types"

/**
 * The product's picture imported into the library (free); nothing when there
 * is none or it was refused. A picture is an extra: a dead address (a catalog's
 * link expires) must not lose a text the AI was already paid for.
 */
export const importProductImage = async (
  session: MediaImportSession,
  url: string | null | undefined,
): Promise<SocialMediaInput[]> => {
  if (!url) {
    return []
  }
  try {
    const [row] = await session.resolve([{ url }])
    return row?.mediaLibraryFileId
      ? [{ mediaLibraryFileId: row.mediaLibraryFileId }]
      : []
  } catch (error) {
    if (!(error instanceof ChatbotXException)) {
      throw error
    }
    logger.info(
      { err: toLogSafeError(error) },
      "posts ai: the product image was not imported",
    )
    return []
  }
}
