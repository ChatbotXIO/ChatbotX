import { useTranslations } from "next-intl"
import { useTenantSettings } from "@/features/tenant/tenant-settings-provider"
import type {
  ManualTokenConnectConfig,
  ManualTokenMessageKey,
  ManualTokenTranslator,
} from "../lib/manual-token-connect"

/**
 * A translator that fills `{brand}` with the tenant's product name, so no
 * message names the platform itself (white label).
 */
export function useBrandedTranslator(): ManualTokenTranslator {
  const t = useTranslations()
  const { name: brand } = useTenantSettings()
  return (key, values) => t(key, { brand, ...values })
}

/** The channel's own text for one of the shared manual-token message keys. */
export function useManualTokenMessages(
  config: Pick<ManualTokenConnectConfig, "messagesPrefix">,
) {
  const t = useBrandedTranslator()
  return (
    key: ManualTokenMessageKey,
    values?: Record<string, string | number>,
  ) => t(`${config.messagesPrefix}.${key}`, values)
}
