import { defineRelationsPart } from "drizzle-orm"
// biome-ignore lint/performance/noNamespaceImport: drizzle schema
import * as schema from "../schema"

export const voiceAudioCodesEndpointRelations = defineRelationsPart(
  schema,
  (r) => ({
    voiceAudioCodesEndpointModel: {
      workspace: r.one.workspaceModel({
        from: r.voiceAudioCodesEndpointModel.workspaceId,
        to: r.workspaceModel.id,
        optional: false,
      }),
    },
  }),
)
