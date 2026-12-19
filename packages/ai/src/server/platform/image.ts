import {
  AiPlatformError,
  providerModelKey,
} from "@chatbotx.io/business/ai-platform/runtime"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { type ImageModel, type ImageModelMiddleware, wrapImageModel } from "ai"
import { normalizeAIModelId } from "../factory"
import type { PlatformErrorContext } from "./error-mask"
import { platformProviderOf, resolvePlatformRun } from "./language-model"
import {
  createPlatformCallGuard,
  mediaTokenUsage,
  type PlatformBilling,
  runPlatformCall,
} from "./middleware"

/** The image steps that run on the AI Platform. */
export type PlatformImageStep =
  | { stepType: "aiGenerateImage" }
  | { stepType: "aiEditImage" }

export type PlatformImageModel = {
  /** The provider image model wrapped with the credit middleware. */
  model: ImageModel
  /** The model actually run (the default when the step named none). */
  modelId: string
  provider: PlatformAiProvider
}

/**
 * Charges an AI Platform image model: credits are checked before the first
 * call of the run, every call that returns images is charged once at the
 * model's configured price using reported token totals when available;
 * a failed call is never charged and errors are masked.
 */
export const createPlatformImageMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): ImageModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  return {
    specificationVersion: "v4",
    wrapGenerate: ({ doGenerate }) =>
      runPlatformCall(guard, doGenerate, (result) =>
        mediaTokenUsage(result.usage),
      ),
  }
}

/**
 * The image model of one AI Platform run (Generate Image / Edit Image).
 * Throws `AiPlatformError` as `resolvePlatformRun` does, and
 * `capabilityUnavailable` when the provider SDK has no image models.
 */
export const createPlatformImageModel = async (props: {
  workspaceId: string
  step: PlatformImageStep
  /** The model the step names; `""` = default. */
  modelId?: string
}): Promise<PlatformImageModel> => {
  const { grant, modelId, billing, context } = await resolvePlatformRun(props)
  const provider = platformProviderOf(grant)
  if (!("image" in provider)) {
    throw new AiPlatformError("capabilityUnavailable")
  }
  const baseModel = provider.image(
    normalizeAIModelId(
      grant.provider,
      providerModelKey(grant.modelEntries, modelId),
    ),
  )

  return {
    model: wrapImageModel({
      model: baseModel,
      middleware: createPlatformImageMiddleware({ billing, context }),
    }),
    modelId,
    provider: grant.provider,
  }
}
