import { keys } from "../keys"

/**
 * `PLATFORM_AI_PROVIDERS_ENABLED`. Reads env only (no I/O), so it is cheap
 * enough to check on every provider HTTP request. BYOK never goes through it.
 */
export const isPlatformAiProvidersEnabled = (): boolean =>
  keys().PLATFORM_AI_PROVIDERS_ENABLED
