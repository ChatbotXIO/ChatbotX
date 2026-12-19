import type {
  PlatformAiDefaultModels,
  PlatformAiProvider,
} from "@chatbotx.io/database/partials"
import type {
  PlatformAiCapability,
  PlatformAiCatalog,
  PlatformAiCatalogEntry,
} from "./types"

/** Default candidates are consumed on first enable; never replace an existing choice. */
export const firstEnableDefaults = (props: {
  entries: readonly PlatformAiCatalogEntry[]
  enabledModels: readonly string[]
  previouslyEnabled: readonly string[]
  preferred: PlatformAiDefaultModels
}): PlatformAiDefaultModels => {
  const defaults = { ...props.preferred }
  const enabled = new Set(props.enabledModels)
  const previous = new Set(props.previouslyEnabled)
  const taken = new Set(
    props.entries
      .filter((entry) => enabled.has(entry.model) && previous.has(entry.model))
      .flatMap((entry) => entry.capabilities),
  )
  for (const entry of [...props.entries].sort(
    (a, b) => a.position - b.position,
  )) {
    if (!enabled.has(entry.model) || previous.has(entry.model)) {
      continue
    }
    for (const capability of entry.suggestedDefaultFor) {
      if (
        entry.capabilities.includes(capability) &&
        !taken.has(capability) &&
        !defaults[capability]
      ) {
        defaults[capability] = entry.model
      }
    }
  }
  return defaults
}

// Pure and client-safe: every function takes the catalog (or entries) as an
// argument.

/** Stable model ids/defaults are independent of the provider's editable key. */
export const providerModelKey = (
  entries:
    | readonly Pick<PlatformAiCatalogEntry, "model" | "providerModel">[]
    | undefined,
  model: string,
): string =>
  entries?.find((entry) => entry.model === model)?.providerModel ?? model

const DAY_MS = 86_400_000
const RETIREMENT_WINDOW_DAYS = 30

/**
 * `retiresAt` when the model shuts down within 30 days (or already has): such
 * a model is never offered or run. `undefined` otherwise.
 */
export const retiringModelDate = (
  retiresAt: string | null | undefined,
  now = Date.now(),
): string | undefined =>
  retiresAt &&
  Date.parse(`${retiresAt}T00:00:00Z`) <= now + RETIREMENT_WINDOW_DAYS * DAY_MS
    ? retiresAt
    : undefined

/** The entries in display order: by position, then by id for a stable tie. */
const inDisplayOrder = (
  entries: readonly PlatformAiCatalogEntry[],
): PlatformAiCatalogEntry[] =>
  [...entries].sort(
    (a, b) => a.position - b.position || a.model.localeCompare(b.model),
  )

/** The catalog an owner's entries describe: provider → capability → models. */
export const catalogFromEntries = (
  entries: readonly PlatformAiCatalogEntry[],
): PlatformAiCatalog => {
  const catalog: PlatformAiCatalog = {
    openai: {},
    gemini: {},
    claude: {},
    deepseek: {},
  }
  for (const entry of inDisplayOrder(entries)) {
    for (const capability of entry.capabilities) {
      const models =
        (catalog[entry.provider][capability] as string[] | undefined) ?? []
      models.push(entry.model)
      catalog[entry.provider][capability] = models
    }
  }
  return catalog
}

/** The capabilities `model` has with `provider`, in catalog order. Empty = not in the catalog. */
export const capabilitiesOf = (
  catalog: PlatformAiCatalog,
  provider: PlatformAiProvider,
  model: string,
): PlatformAiCapability[] =>
  (
    Object.entries(catalog[provider]) as [
      PlatformAiCapability,
      readonly string[] | undefined,
    ][]
  )
    .filter(([, models]) => models?.includes(model))
    .map(([capability]) => capability)

/** Every model the catalog lists for `provider`, once each, in catalog order. */
export const modelsOf = (
  catalog: PlatformAiCatalog,
  provider: PlatformAiProvider,
): string[] => [...new Set(Object.values(catalog[provider]).flat())]

export const isCatalogModel = (
  catalog: PlatformAiCatalog,
  provider: PlatformAiProvider,
  model: string,
): boolean => capabilitiesOf(catalog, provider, model).length > 0

/**
 * The default model for a capability: the one the admin chose
 * (`preferred`) while it is still enabled and still offers the capability,
 * otherwise the first model, in catalog order, that the admin enabled.
 * `undefined` when the provider has no enabled model for it (the step then
 * reports `capabilityUnavailable`).
 */
export const defaultModelFor = (props: {
  catalog: PlatformAiCatalog
  provider: PlatformAiProvider
  capability: PlatformAiCapability
  enabledModels: readonly string[]
  /** The admin's chosen default per capability, if any. */
  preferred?: Partial<Record<string, string>>
}): string | undefined => {
  const enabled = new Set(props.enabledModels)
  const candidates = props.catalog[props.provider][props.capability]
  const chosen = props.preferred?.[props.capability]
  if (chosen && enabled.has(chosen) && candidates?.includes(chosen)) {
    return chosen
  }
  return candidates?.find((model) => enabled.has(model))
}

/** The default model of every capability the provider has an enabled model for. */
export const defaultModelsFor = (props: {
  catalog: PlatformAiCatalog
  provider: PlatformAiProvider
  enabledModels: readonly string[]
  preferred?: Partial<Record<string, string>>
}): Partial<Record<PlatformAiCapability, string>> => {
  const defaults: Partial<Record<PlatformAiCapability, string>> = {}
  for (const capability of Object.keys(
    props.catalog[props.provider],
  ) as PlatformAiCapability[]) {
    const model = defaultModelFor({ ...props, capability })
    if (model) {
      defaults[capability] = model
    }
  }
  return defaults
}

/** The flow steps that run on the AI Platform. */
export type PlatformAiStep =
  | { stepType: "aiGenerateText" }
  | { stepType: "aiGenerateTextAgent" }
  | { stepType: "aiAnalyzeImage" }
  | { stepType: "aiExtractData"; inputType: "text" | "image" | "file" }
  | { stepType: "aiGenerateImage" }
  | { stepType: "aiEditImage" }
  | { stepType: "aiSpeechToText" }
  | { stepType: "aiTextToSpeech" }

/**
 * The capability a step needs. `aiExtractData` depends on what it reads: text
 * needs `chat`, an image `imageInput`, a file (PDF) `fileInput`.
 */
export const capabilityOfStep = (
  step: PlatformAiStep,
): PlatformAiCapability => {
  switch (step.stepType) {
    case "aiGenerateText":
    case "aiGenerateTextAgent":
      return "chat"
    case "aiAnalyzeImage":
      return "imageInput"
    case "aiExtractData":
      switch (step.inputType) {
        case "image":
          return "imageInput"
        case "file":
          return "fileInput"
        default:
          return "chat"
      }
    case "aiGenerateImage":
      return "imageGenerate"
    case "aiEditImage":
      return "imageEdit"
    case "aiSpeechToText":
      return "speechToText"
    case "aiTextToSpeech":
      return "textToSpeech"
    default: {
      const exhaustive: never = step
      return exhaustive
    }
  }
}
