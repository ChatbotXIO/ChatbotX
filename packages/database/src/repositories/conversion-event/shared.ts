import { sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { and, type DatabaseClient, eq } from "../../client"
import type { ConversionOriginStore } from "../../partials/conversion-event"
import {
  adsConversionEventModel,
  contactInboxModel,
  conversionEventModel,
  integrationInstagramModel,
  integrationMessengerModel,
  integrationWhatsappModel,
  metaCapiEventModel,
} from "../../schema"

export const pendingMetaCapiStatuses = ["pending", "sending"] as const

// A function, not a module constant: repositories are imported by tests that mock
// the client module, and a `sql` tag evaluated at import time would break them.
const inboxIdOf = () =>
  sql<string | null>`COALESCE(
  ${integrationMessengerModel.inboxId},
  ${integrationInstagramModel.inboxId},
  ${integrationWhatsappModel.inboxId}
)`

/** A `MetaCapiEvent` select with its destination inbox and contact joined in. */
export const selectMetaCapiWithLinks = (tx: DatabaseClient) =>
  tx
    .select({
      event: metaCapiEventModel,
      inboxId: inboxIdOf(),
      contactId: contactInboxModel.contactId,
    })
    .from(metaCapiEventModel)
    .leftJoin(
      integrationMessengerModel,
      and(
        eq(metaCapiEventModel.channel, "messenger"),
        eq(integrationMessengerModel.id, metaCapiEventModel.integrationId),
      ),
    )
    .leftJoin(
      integrationInstagramModel,
      and(
        eq(metaCapiEventModel.channel, "instagram"),
        eq(integrationInstagramModel.id, metaCapiEventModel.integrationId),
      ),
    )
    .leftJoin(
      integrationWhatsappModel,
      and(
        eq(metaCapiEventModel.channel, "whatsapp"),
        eq(integrationWhatsappModel.id, metaCapiEventModel.integrationId),
      ),
    )
    .leftJoin(
      contactInboxModel,
      eq(contactInboxModel.id, metaCapiEventModel.contactInboxId),
    )

/** An `AdsConversionEvent` select with its destination inbox and contact joined in. */
export const selectAdsConversionWithLinks = (tx: DatabaseClient) =>
  tx
    .select({
      event: adsConversionEventModel,
      inboxId: inboxIdOf(),
      contactId: contactInboxModel.contactId,
    })
    .from(adsConversionEventModel)
    .leftJoin(
      integrationMessengerModel,
      eq(
        integrationMessengerModel.id,
        adsConversionEventModel.integrationMessengerId,
      ),
    )
    .leftJoin(
      integrationInstagramModel,
      eq(
        integrationInstagramModel.id,
        adsConversionEventModel.integrationInstagramId,
      ),
    )
    .leftJoin(
      integrationWhatsappModel,
      eq(
        integrationWhatsappModel.id,
        adsConversionEventModel.integrationWhatsappId,
      ),
    )
    .leftJoin(
      contactInboxModel,
      eq(contactInboxModel.id, adsConversionEventModel.contactInboxId),
    )

/** A history row of the working row `id` (they share their time and the origin id). */
export const historyOf = (
  originStore: ConversionOriginStore,
  id: PgColumn,
  occurredAt: PgColumn,
  tx: DatabaseClient,
) =>
  tx
    .select({ one: sql`1` })
    .from(conversionEventModel)
    .where(
      and(
        eq(conversionEventModel.originStore, originStore),
        eq(conversionEventModel.originId, sql`${id}::text`),
        eq(conversionEventModel.occurredAt, occurredAt),
      ),
    )
