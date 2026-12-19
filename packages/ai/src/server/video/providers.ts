import { integrationSeedanceService } from "@chatbotx.io/business/integration-seedance/service"
import { secretTextAuthSchema } from "@chatbotx.io/sdk"
import {
  SEEDANCE_BASE_URLS,
  SEEDANCE_DEFAULT_MODELS,
  type SeedanceVendor,
  seedanceVendorOfAuth,
  seedanceVendorOfModel,
} from "@chatbotx.io/utils/video-models"
import { createEvolinkProvider } from "./evolink"
import type { VideoGenerationProvider } from "./provider"
import { createSeedanceProvider } from "./seedance"

const ADAPTERS: Record<
  SeedanceVendor,
  (props: {
    apiKey: string
    baseUrl: string
    model: string
  }) => VideoGenerationProvider
> = {
  byteplus: createSeedanceProvider,
  evolink: createEvolinkProvider,
}

/**
 * The adapter of the workspace's connected video account (a Seedance key, from
 * BytePlus or from EvoLink), or `null` when none is connected, its key is
 * unreadable, or the account is now another vendor's than the one `model`
 * belongs to (its key and task ids mean nothing there). The worker and the
 * service know only {@link VideoGenerationProvider}.
 */
export async function resolveVideoProvider(
  workspaceId: string,
  /** The model a job was confirmed with; stopping a task needs none. */
  model?: string,
): Promise<VideoGenerationProvider | null> {
  const row = await integrationSeedanceService.findByWorkspaceId(workspaceId)
  const auth = secretTextAuthSchema.safeParse(row?.auth)
  if (!(row && auth.success)) {
    return null
  }
  const vendor = seedanceVendorOfAuth(auth.data)
  const modelVendor = model ? seedanceVendorOfModel(model) : null
  if (modelVendor && modelVendor !== vendor) {
    return null
  }
  return ADAPTERS[vendor]({
    apiKey: auth.data.secretText,
    baseUrl: SEEDANCE_BASE_URLS[vendor],
    model: model ?? SEEDANCE_DEFAULT_MODELS[vendor],
  })
}
