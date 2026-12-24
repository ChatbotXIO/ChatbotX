import {
  AiPlatformError,
  aiPlatformChargeService,
  capabilitiesOf,
  capabilityOfStep,
  defaultModelFor,
  type PlatformAiCapability,
  type PlatformAiCatalog,
  type PlatformAiGrant,
  type PlatformAiStep,
  providerModelKey,
  resolvePlatformGrant,
} from "@chatbotx.io/business/ai-platform/runtime"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { type LanguageModel, wrapLanguageModel } from "ai"
import { providerSdkFactories } from "../../core/factory"
import { normalizeAIModelId } from "../factory"
import type { PlatformErrorContext } from "./error-mask"
import {
  createPlatformLanguageMiddleware,
  type PlatformBilling,
} from "./middleware"

/**
 * The model a step runs: the one it names when the admin still has it
 * enabled and it can do what the step needs, otherwise the capability's
 * default (the first enabled model in catalog order). `undefined` when the
 * provider has no enabled model for the capability.
 */
export const resolvePlatformModelId = (props: {
  catalog: PlatformAiCatalog
  provider: PlatformAiProvider
  capability: PlatformAiCapability
  enabledModels: readonly string[]
  /** The admin's chosen default per capability. */
  preferred?: Partial<Record<string, string>>
  /** `""` / `undefined` = the default model. */
  requested: string | undefined
}): string | undefined => {
  const requested = props.requested?.trim()
  if (
    requested &&
    props.enabledModels.includes(requested) &&
    capabilitiesOf(props.catalog, props.provider, requested).includes(
      props.capability,
    )
  ) {
    return requested
  }
  return defaultModelFor(props)
}

export type PlatformLanguageModel = {
  /** The provider model wrapped with the credit middleware. */
  model: Exclude<LanguageModel, string>
  providerModelId: string
  /** The model actually run (the default when the step named none). */
  modelId: string
  provider: PlatformAiProvider
}

/**
 * One AI Platform run: the workspace's grant (never cached with its key), the
 * model picked for the step, and how that run is billed. Shared by every
 * model kind (language, image, speech, transcription).
 */
export type PlatformRun = {
  grant: PlatformAiGrant
  modelId: string
  billing: PlatformBilling
  context: PlatformErrorContext
}

/**
 * Resolves the grant and picks the model for one run.
 *
 * Throws `AiPlatformError`: `workspaceDisabled` / `notConfigured` /
 * `disabled` / `credentialUnreadable` from the grant, `capabilityUnavailable`
 * when the active provider has no enabled model for the step (reading images
 * with DeepSeek, speech with Claude). Nothing is called and nothing is
 * charged then.
 */
export const resolvePlatformRun = async (
  props: {
    workspaceId: string
    feature?: string
    /** The model the step names; `""` = default. */
    modelId?: string
  } & (
    | { step: PlatformAiStep }
    /** For a run that is no flow step (AI file embeddings). */
    | { capability: PlatformAiCapability }
  ),
): Promise<PlatformRun> => {
  const resolved = await resolvePlatformGrant(props.workspaceId)
  if (!resolved.ok) {
    throw new AiPlatformError(resolved.reason)
  }
  const { grant } = resolved

  const modelId = resolvePlatformModelId({
    catalog: grant.catalog,
    provider: grant.provider,
    capability:
      "step" in props ? capabilityOfStep(props.step) : props.capability,
    enabledModels: grant.models.map(({ model }) => model),
    preferred: grant.defaultModels,
    requested: props.modelId,
  })
  if (!modelId) {
    throw new AiPlatformError("capabilityUnavailable")
  }

  return {
    grant,
    modelId,
    billing: aiPlatformChargeService.forModel(
      grant,
      modelId,
      normalizeAIModelId(
        grant.provider,
        providerModelKey(grant.modelEntries, modelId),
      ),
      props.feature ??
        ("step" in props ? props.step.stepType : props.capability),
    ),
    context: {
      workspaceId: grant.workspaceId,
      provider: grant.provider,
      model: modelId,
    },
  }
}

/** The provider SDK built with the run's key (`apiKey` never leaves memory). */
export const platformProviderOf = (grant: PlatformAiGrant) =>
  providerSdkFactories[grant.provider]({ apiKey: grant.apiKey })

/**
 * Builds the language model for one AI Platform run (one step run or one
 * reply): resolves the run (`resolvePlatformRun`), creates the provider with
 * the grant's key and wraps it with the credit middleware. Each provider attempt needs its own authorization.
 *
 * Throws `AiPlatformError` as `resolvePlatformRun` does.
 */
export const createPlatformLanguageModel = async (
  props: {
    workspaceId: string
    feature?: string
    /** The model the step names; `""` = default. */
    modelId?: string
  } & ({ step: PlatformAiStep } | { capability: "chat" }),
): Promise<PlatformLanguageModel> => {
  const { grant, modelId, billing, context } = await resolvePlatformRun(props)
  const baseModel = platformProviderOf(grant)(
    normalizeAIModelId(
      grant.provider,
      providerModelKey(grant.modelEntries, modelId),
    ),
  )

  return {
    providerModelId: baseModel.modelId,
    model: wrapLanguageModel({
      model: baseModel,
      middleware: createPlatformLanguageMiddleware({
        billing,
        context,
      }),
    }),
    modelId,
    provider: grant.provider,
  }
}
