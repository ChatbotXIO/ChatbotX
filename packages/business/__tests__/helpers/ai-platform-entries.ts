import type {
  PlatformAiCapability,
  PlatformAiCatalog,
  PlatformAiCatalogEntry,
} from "../../src/ai-platform/types"

/** The entries a test fixture catalog stands for: one per model, in list order. */
export const entriesFromCatalog = (
  catalog: PlatformAiCatalog,
): PlatformAiCatalogEntry[] => {
  const entries = new Map<string, PlatformAiCatalogEntry>()
  for (const [provider, byCapability] of Object.entries(catalog) as [
    PlatformAiCatalogEntry["provider"],
    Partial<Record<PlatformAiCapability, readonly string[]>>,
  ][]) {
    for (const [capability, models] of Object.entries(byCapability) as [
      PlatformAiCapability,
      readonly string[],
    ][]) {
      for (const model of models) {
        const key = `${provider}:${model}`
        const existing = entries.get(key)
        if (existing) {
          existing.capabilities.push(capability)
        } else {
          entries.set(key, {
            provider,
            model,
            name: model,
            providerModel: model,
            capabilities: [capability],
            suggestedDefaultFor: [],
            position: entries.size,
            retiresAt: null,
          })
        }
      }
    }
  }
  return [...entries.values()]
}

export const entry = (
  provider: PlatformAiCatalogEntry["provider"],
  model: string,
  capabilities: PlatformAiCapability[] = ["chat"],
  extra: Partial<PlatformAiCatalogEntry> = {},
): PlatformAiCatalogEntry => ({
  provider,
  model,
  name: model,
  providerModel: model,
  capabilities,
  suggestedDefaultFor: [],
  position: 0,
  retiresAt: null,
  ...extra,
})

/** Submit the same version a caller reading this provider's current draft would see. */
export async function saveModels(
  props: Omit<
    Parameters<
      typeof import("../../src/ai-platform/credential-service").aiPlatformCredentialService.saveModels
    >[0],
    "expectedVersion"
  >,
) {
  const { aiPlatformCredentialService, credentialOwnerOf, modelsVersionOf } =
    await import("../../src/ai-platform/credential-service")
  const { aiPlatformModelService } = await import(
    "../../src/ai-platform/model-service"
  )
  const { platformAiCredentialRepository } = await import(
    "@chatbotx.io/database/repositories"
  )
  const userId = credentialOwnerOf(props.scope)
  const { provider } = props
  const row = await platformAiCredentialRepository.findByOwnerProvider({
    userId,
    provider,
  })
  const entries = await aiPlatformModelService.listProvider({
    userId,
    provider,
  })
  const expectedVersion = await modelsVersionOf(userId, provider, row, entries)
  return aiPlatformCredentialService.saveModels({ ...props, expectedVersion })
}
