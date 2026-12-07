import type { DatabaseClient } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import { messengerMessageTemplateService } from "../messenger-message-template/service"
import { whatsappMessageTemplateService } from "../whatsapp-message-template/service"
import type { AdsEligibleChannel } from "./channel-fields"

/**
 * Where the message templates of one destination live, for the channels that have
 * them (a template belongs to one WhatsApp number or Messenger Page). A channel
 * absent from the map has no templates: a `templateSent` rule cannot target it.
 */
export const ruleTemplateSources: Partial<
  Record<
    AdsEligibleChannel,
    {
      listApproved: (input: {
        workspaceId: string
        integrationId: string
      }) => Promise<{ id: string; name: string; language: string }[]>
      /** The ids among `templateIds` that belong to the destination. */
      listOwnedIds: (
        input: { integrationId: string; templateIds: string[] },
        tx?: DatabaseClient,
      ) => Promise<string[]>
    }
  >
> = {
  whatsapp: {
    listApproved: ({ workspaceId, integrationId }) =>
      whatsappMessageTemplateService.list({
        where: {
          workspaceId,
          integrationWhatsappId: integrationId,
          status: "APPROVED",
        },
      }),
    listOwnedIds: (input, tx) =>
      adsConversionRuleRepository.listOwnedTemplateIds(
        { channel: "whatsapp", ...input },
        tx,
      ),
  },
  messenger: {
    listApproved: ({ workspaceId, integrationId }) =>
      messengerMessageTemplateService.list({
        where: {
          workspaceId,
          integrationMessengerId: integrationId,
          status: "APPROVED",
        },
      }),
    listOwnedIds: (input, tx) =>
      adsConversionRuleRepository.listOwnedTemplateIds(
        { channel: "messenger", ...input },
        tx,
      ),
  },
}
