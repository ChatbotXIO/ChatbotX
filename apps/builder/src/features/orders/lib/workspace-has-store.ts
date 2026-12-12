import "server-only"

import { productService } from "@chatbotx.io/business"
import { logger } from "@/lib/log"

/**
 * Whether the workspace sells anything (its own catalog or a connected
 * store's): only then do order filters mean something in the inbox. A failure
 * answers `true`, so an order filter in the link is kept rather than dropped.
 */
export const workspaceHasStore = async (
  workspaceId: string,
): Promise<boolean> => {
  try {
    return await productService.hasAny(workspaceId)
  } catch (err) {
    logger.warn({ err, workspaceId }, "workspaceHasStore: product check failed")
    return true
  }
}
