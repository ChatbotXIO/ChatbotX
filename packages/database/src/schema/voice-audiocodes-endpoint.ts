import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * Workspace-level AudioCodes LiveHub credential: one bearer token shared by
 * every AudioCodes number of the workspace. Only the SHA-256 hash and a
 * display prefix are stored; the token is shown once.
 */
export const voiceAudioCodesEndpointModel = pgTable(
  "VoiceAudioCodesEndpoint",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    tokenHash: text().notNull(),
    tokenPrefix: text().notNull(),
  },
  (table) => [
    uniqueIndex("VoiceAudioCodesEndpoint_workspaceId_key").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    uniqueIndex("VoiceAudioCodesEndpoint_tokenHash_key").using(
      "btree",
      table.tokenHash.asc().nullsLast(),
    ),
  ],
)
