import { type DatabaseClient, db } from "../../client"

export const messengerMessageTemplateRepository = {
  /**
   * Template ids for a Messenger page, used to filter flows by their
   * start-step template (`sendMessengerTemplateMessage`). Read-only; `status`
   * narrows to one Meta review status (e.g. `APPROVED`).
   */
  async listIdsByIntegration(
    input: { integrationMessengerId: string; status?: string },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const templates = await tx.query.messengerMessageTemplateModel.findMany({
      where: {
        integrationMessengerId: input.integrationMessengerId,
        ...(input.status ? { status: input.status } : {}),
      },
      columns: { id: true },
    })
    return templates.map((t) => t.id)
  },
}
