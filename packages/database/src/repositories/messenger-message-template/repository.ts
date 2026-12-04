import { and, type DatabaseClient, db, eq } from "../../client"
import type { MessengerTemplateStatus } from "../../partials"
import {
  integrationMessengerModel,
  messengerMessageTemplateModel,
} from "../../schema"

export const messengerMessageTemplateRepository = {
  /**
   * Template ids for the Messenger page behind an inbox, used to filter flows
   * by their start-step template (`sendMessengerTemplateMessage`). Read-only
   * and workspace-scoped through the page; `status` narrows to one Meta review
   * status (e.g. `APPROVED`). An inbox that is not a Messenger page in this
   * workspace yields `[]`.
   */
  async listIdsByInbox(
    input: {
      workspaceId: string
      inboxId: string
      status?: MessengerTemplateStatus
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: messengerMessageTemplateModel.id })
      .from(messengerMessageTemplateModel)
      .innerJoin(
        integrationMessengerModel,
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          integrationMessengerModel.id,
        ),
      )
      .where(
        and(
          eq(integrationMessengerModel.inboxId, input.inboxId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
          input.status
            ? eq(messengerMessageTemplateModel.status, input.status)
            : undefined,
        ),
      )
    return rows.map((row) => row.id)
  },
}
