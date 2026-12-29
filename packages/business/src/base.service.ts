import { invalidateCacheByTags } from "@chatbotx.io/redis"
import { dispatchAuditRecord } from "./audit/dispatcher"
import { logger } from "./logger"

export class BaseService {
  protected invalidateCacheTags(tags: string | string[]) {
    return invalidateCacheByTags(Array.isArray(tags) ? tags : [tags])
  }

  protected audit(action: string, detail: string) {
    return dispatchAuditRecord({ action, detail })
  }

  /** Best-effort: an audit failure must not undo an already-committed write. */
  protected async safeAudit(action: string, detail: string): Promise<void> {
    try {
      await this.audit(action, detail)
    } catch (err) {
      logger.warn({ err, action }, "Failed to record audit log")
    }
  }
}
