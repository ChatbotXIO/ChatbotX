import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import {
  adsConversionEventModel,
  adsConversionRuleModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
} from "../../schema"

/** Per channel, the integration table that owns the destination. */
export const integrationByChannel = {
  messenger: integrationMessengerModel,
  instagram: integrationInstagramModel,
  whatsapp: integrationWhatsappModel,
} as const satisfies Record<MetaCapiChannel, unknown>

/**
 * Rows that cannot host a Conversions API destination: an Instagram Business
 * Login integration (`type = 'instagram'`) has no Page and no dataset.
 */
export const supportedRowFilter = {
  messenger: sql`TRUE`,
  instagram: sql`${integrationInstagramModel.type} = 'facebook'`,
  whatsapp: sql`TRUE`,
} as const satisfies Record<MetaCapiChannel, unknown>

/**
 * Per channel, the column naming the Meta resource the dataset belongs to (the
 * Page, the Instagram account, the WhatsApp Business Account). It outlives the
 * integration row: reconnecting the same Page gives the same value.
 */
export const metaResourceColumn = {
  messenger: integrationMessengerModel.pageId,
  instagram: integrationInstagramModel.igId,
  whatsapp: integrationWhatsappModel.wabaId,
} as const satisfies Record<MetaCapiChannel, unknown>

/** Per channel, the integration column of `AdsConversionRule` (the destination a rule belongs to). */
export const adsConversionRuleIntegrationColumn = {
  messenger: adsConversionRuleModel.integrationMessengerId,
  instagram: adsConversionRuleModel.integrationInstagramId,
  whatsapp: adsConversionRuleModel.integrationWhatsappId,
} as const satisfies Record<MetaCapiChannel, PgColumn>

/** Per channel, the integration column of `AdsConversionEvent`. */
export const adsConversionEventIntegrationColumn = {
  messenger: adsConversionEventModel.integrationMessengerId,
  instagram: adsConversionEventModel.integrationInstagramId,
  whatsapp: adsConversionEventModel.integrationWhatsappId,
} as const satisfies Record<MetaCapiChannel, PgColumn>
