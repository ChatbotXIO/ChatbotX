import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { and, type DatabaseClient, db, eq, inArray } from "../../client"
import {
  adsConversionRuleModel,
  contactInboxModel,
  contactModel,
  fileModel,
  flowModel,
  importModel,
  userModel,
  workspaceMemberModel,
} from "../../schema"
import { integrationByChannel } from "../meta-capi-destination/channels"
import type { ConversionEventLabels } from "./types"

export const conversionEventLabelMethods = {
  /**
   * The names an events page shows, in one round trip of keyed lookups (every
   * list is bounded by the page): destinations by inbox, contacts, flows,
   * imports (their file name) and members. Each is scoped to the workspace.
   */
  async resolveLabels(
    input: {
      workspaceId: string
      inboxes: { channel: MetaCapiChannel; inboxId: string }[]
      contactIds?: string[]
      contactInboxIds?: string[]
      ruleIds?: string[]
      flowIds?: string[]
      importIds?: string[]
      userIds?: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<ConversionEventLabels> {
    const { workspaceId } = input
    const inboxIdsOf = (channel: MetaCapiChannel): string[] =>
      input.inboxes
        .filter((inbox) => inbox.channel === channel)
        .map(({ inboxId }) => inboxId)
    const destinationNames = async (
      channel: MetaCapiChannel,
    ): Promise<[string, string | null][]> => {
      const inboxIds = inboxIdsOf(channel)
      if (inboxIds.length === 0) {
        return []
      }
      const table = integrationByChannel[channel]
      const rows = await tx
        .select({ inboxId: table.inboxId, name: table.name })
        .from(table)
        .where(
          and(
            eq(table.workspaceId, workspaceId),
            inArray(table.inboxId, inboxIds),
          ),
        )
      return rows.map((row) => [`${channel}:${row.inboxId}`, row.name])
    }
    const [
      messenger,
      instagram,
      whatsapp,
      contacts,
      contactInboxes,
      rules,
      flows,
      imports,
      users,
    ] = await Promise.all([
      destinationNames("messenger"),
      destinationNames("instagram"),
      destinationNames("whatsapp"),
      input.contactIds?.length
        ? tx
            .select({ id: contactModel.id, name: contactModel.fullName })
            .from(contactModel)
            .where(
              and(
                eq(contactModel.workspaceId, workspaceId),
                inArray(contactModel.id, input.contactIds),
              ),
            )
        : [],
      input.contactInboxIds?.length
        ? tx
            .select({
              id: contactInboxModel.id,
              contactId: contactModel.id,
              name: contactModel.fullName,
            })
            .from(contactInboxModel)
            .innerJoin(
              contactModel,
              eq(contactModel.id, contactInboxModel.contactId),
            )
            .where(
              and(
                eq(contactModel.workspaceId, workspaceId),
                inArray(contactInboxModel.id, input.contactInboxIds),
              ),
            )
        : [],
      input.ruleIds?.length
        ? tx
            .select({
              id: adsConversionRuleModel.id,
              eventType: adsConversionRuleModel.eventType,
              trigger: adsConversionRuleModel.trigger,
            })
            .from(adsConversionRuleModel)
            .where(
              and(
                eq(adsConversionRuleModel.workspaceId, workspaceId),
                inArray(adsConversionRuleModel.id, input.ruleIds),
              ),
            )
        : [],
      input.flowIds?.length
        ? tx
            .select({ id: flowModel.id, name: flowModel.name })
            .from(flowModel)
            .where(
              and(
                eq(flowModel.workspaceId, workspaceId),
                inArray(flowModel.id, input.flowIds),
              ),
            )
        : [],
      input.importIds?.length
        ? tx
            .select({ id: importModel.id, name: fileModel.fileName })
            .from(importModel)
            .innerJoin(fileModel, eq(fileModel.id, importModel.fileId))
            .where(
              and(
                eq(importModel.workspaceId, workspaceId),
                inArray(importModel.id, input.importIds),
              ),
            )
        : [],
      input.userIds?.length
        ? tx
            .select({ id: userModel.id, name: userModel.name })
            .from(workspaceMemberModel)
            .innerJoin(userModel, eq(userModel.id, workspaceMemberModel.userId))
            .where(
              and(
                eq(workspaceMemberModel.workspaceId, workspaceId),
                inArray(workspaceMemberModel.userId, input.userIds),
              ),
            )
        : [],
    ])
    const byKey = <TRow extends { name: string | null }>(
      rows: TRow[],
      key: (row: TRow) => string,
    ): Record<string, string | null> =>
      Object.fromEntries(rows.map((row) => [key(row), row.name]))
    return {
      destinations: Object.fromEntries([
        ...messenger,
        ...instagram,
        ...whatsapp,
      ]),
      contacts: byKey(contacts, ({ id }) => id),
      contactInboxes: Object.fromEntries(
        contactInboxes.map(({ id, contactId, name }) => [
          id,
          { contactId, name },
        ]),
      ),
      rules: Object.fromEntries(
        rules.map(({ id, eventType, trigger }) => [id, { eventType, trigger }]),
      ),
      flows: byKey(flows, ({ id }) => id),
      imports: byKey(imports, ({ id }) => id),
      users: byKey(users, ({ id }) => id),
    }
  },
}
