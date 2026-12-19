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
