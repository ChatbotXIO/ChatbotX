import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const shortLinkRelations = defineRelationsPart(schema, (r) => ({
  shortLinkModel: {
    contactInbox: r.one.contactInboxModel({
      from: r.shortLinkModel.contactInboxId,
      to: r.contactInboxModel.id,
      alias: "shortLink_contactInbox",
    }),
  },
}))
