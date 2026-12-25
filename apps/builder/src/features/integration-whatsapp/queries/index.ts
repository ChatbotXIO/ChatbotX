import { findOrFail } from "@chatbotx.io/database/client"
import {
  type IntegrationWhatsappClientResource,
  integrationWhatsappRepository,
  type ManualWhatsappWebhookSetup,
} from "@chatbotx.io/database/repositories"
import { integrationWhatsappModel } from "@chatbotx.io/database/schema"
import type { IntegrationWhatsappModel } from "@chatbotx.io/database/types"
import type { PaginatedResponse } from "@/features/common/schema/pagination"

export const listIntegrationWhatsapps = async (
  props: Pick<IntegrationWhatsappModel, "workspaceId">,
): Promise<PaginatedResponse<IntegrationWhatsappClientResource>> => {
  const data =
    await integrationWhatsappRepository.listClientResourcesByWorkspaceId(
      props.workspaceId,
    )

  return { data, pageCount: 1 }
}

/**
 * Webhook values of the manually connected numbers, keyed by integration id.
 * Includes each verify token, so only the settings UI (superAdmin) may call it:
 * never put it in a list shared with the public API.
 */
export const listManualWhatsappWebhookSetups = async (
  props: Pick<IntegrationWhatsappModel, "workspaceId">,
): Promise<Record<string, ManualWhatsappWebhookSetup>> => {
  const rows =
    await integrationWhatsappRepository.listManualWebhookSetupsByWorkspaceId(
      props.workspaceId,
    )

  return Object.fromEntries(rows.map((row) => [row.id, row]))
}

// Returns the FULL row, including the encrypted `auth` and `capiAccessToken`
// columns: several whatsapps/[id]/* server pages legitimately need the real
// `auth` token to call Meta APIs server-side (account-healths, automation,
// ecommerce, useful-links). Never forward this value directly as a prop to a
// "use client" component — pick only the non-secret fields you need first
// (see `IntegrationWhatsappLinkable` / `toIntegrationWhatsappLinkable` below).
export const findIntegrationWhatsapp = async (
  props: Pick<IntegrationWhatsappModel, "workspaceId" | "id">,
): Promise<IntegrationWhatsappModel> =>
  await findOrFail({
    table: integrationWhatsappModel,
    where: props,
    message: "Whatsapp integration not found",
  })

// Safe, non-secret subset of IntegrationWhatsappModel for client components
// that only need to build Meta "manage" deep links / identify the
// integration (e.g. WhatsappAutomationManage, WhatsappFlowsTable,
// WhatsappMessageTemplatesTable). Never add `auth` or `capiAccessToken` here.
export type IntegrationWhatsappLinkable = Pick<
  IntegrationWhatsappModel,
  "id" | "workspaceId" | "businessId" | "wabaId"
>

export const toIntegrationWhatsappLinkable = (
  integration: IntegrationWhatsappModel,
): IntegrationWhatsappLinkable => ({
  id: integration.id,
  workspaceId: integration.workspaceId,
  businessId: integration.businessId,
  wabaId: integration.wabaId,
})
