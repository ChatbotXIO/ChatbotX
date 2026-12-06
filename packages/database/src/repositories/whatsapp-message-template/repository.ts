import { type DatabaseClient, db } from "../../client"
import type { WhatsappTemplateStatus } from "../../partials"

export const whatsappMessageTemplateRepository = {
  /**
   * Template ids for a WhatsApp integration, used to filter flows by their
   * start-step template (`sendWaTemplateMessage`). Kept minimal and
   * read-only — the meta-channels scope owns `syncForIntegration` and other
   * write paths for this table. `status` narrows to one Meta review status
   * (e.g. `APPROVED`).
   */
  async listIdsByIntegration(
    input: { integrationWhatsappId: string; status?: WhatsappTemplateStatus },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const templates = await tx.query.whatsappMessageTemplateModel.findMany({
      where: {
        integrationWhatsappId: input.integrationWhatsappId,
        ...(input.status ? { status: input.status } : {}),
      },
      columns: { id: true },
    })
    return templates.map((t) => t.id)
  },
}
