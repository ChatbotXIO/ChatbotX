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
  boundedSignal,
  createPlatformCallGuard,
  mediaTokenUsage,
  type PlatformBilling,
  requireWithinLimit,
  responseEvidence,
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
  providerModelId: string
  modelId: string
  provider: PlatformAiProvider
}

export const createPlatformImageMiddleware = (props: {
  billing: PlatformBilling
  context: PlatformErrorContext
}): ImageModelMiddleware => {
  const guard = createPlatformCallGuard(props)
  return {
    specificationVersion: "v4",
    transformParams: ({ params }) => {
      const [width, height] = params.size?.split("x").map(Number) ?? [
        1024, 1024,
      ]
      requireWithinLimit(
        params.n === 1 &&
          width > 0 &&
          height > 0 &&
          width <= 4096 &&
          height <= 4096 &&
          Buffer.byteLength(params.prompt ?? "") <= 32_768 &&
          (params.files?.length ?? 0) <= 16,
      )
      const inputs = [...(params.files ?? []), params.mask]
      let bytes = 0
      for (const input of inputs) {
        if (input?.type === "file") {
          bytes += input.data.length
        }
      }
      requireWithinLimit(bytes <= 25 * 1024 * 1024)
      return Promise.resolve({
        ...params,
        abortSignal: boundedSignal(params.abortSignal),
      })
    },
    wrapGenerate: ({ doGenerate, params }) =>
      runPlatformCall(
        guard,
        params.abortSignal ?? boundedSignal(),
        doGenerate,
        (result) => ({
          usage: mediaTokenUsage(result.usage),
          providerOutcome: result.images.some((image) => image.length > 0)
            ? "completed"
            : "empty",
          ...responseEvidence(result.response),
        }),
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
  const providerModelId = normalizeAIModelId(
    grant.provider,
    providerModelKey(grant.modelEntries, modelId),
  )
  const baseModel = provider.image(providerModelId)

  return {
    providerModelId,
    model: wrapImageModel({
      model: baseModel,
      middleware: createPlatformImageMiddleware({ billing, context }),
    }),
    modelId,
    provider: grant.provider,
  }
}
