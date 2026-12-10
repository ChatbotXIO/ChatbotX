import { integrationSeedanceService } from "@chatbotx.io/business"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import { SEEDANCE_BASE_URL } from "@chatbotx.io/utils/video-models"
import type { VideoGenerationProvider } from "./provider"
import { createSeedanceProvider } from "./seedance"

/**
 * The adapter of the workspace's connected video account (Seedance, the only
 * provider so far), or `null` when none is connected (or its key is
 * unreadable). The worker and the service know only
 * {@link VideoGenerationProvider}.
 */
export async function resolveVideoProvider(
  workspaceId: string,
  /** The model a job was confirmed with; the integration's current model when omitted. */
  model?: string,
): Promise<VideoGenerationProvider | null> {
  const row = await integrationSeedanceService.findByWorkspaceId(workspaceId)
  const auth = secretTextAuthSchema.safeParse(row?.auth)
  return row && auth.success
    ? createSeedanceProvider({
        apiKey: auth.data.secretText,
        baseUrl: SEEDANCE_BASE_URL,
        model: model ?? row.model,
      })
    : null
}
