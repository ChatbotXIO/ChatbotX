"use client"

import { useTranslations } from "next-intl"
import { use } from "react"
import { SettingRow } from "@/components/setting-row"
import type { findIntegrationSeedance } from "./queries"
import { SeedanceConnectDialog } from "./seedance-connect-dialog"
import { SeedanceDisconnectDialog } from "./seedance-disconnect-dialog"
import { SeedanceSettings } from "./seedance-settings"

type SeedanceConnectProps = {
  promises: Promise<[Awaited<ReturnType<typeof findIntegrationSeedance>>]>
}

export const SeedanceConnect = ({ promises }: SeedanceConnectProps) => {
  const [integration] = use(promises)
  const t = useTranslations()

  return (
    <>
      <SettingRow
        description={t("seedance.connect.description")}
        label={t("seedance.connect.label")}
      >
        {integration.connected ? (
          <SeedanceDisconnectDialog />
        ) : (
          <SeedanceConnectDialog />
        )}
      </SettingRow>
      {integration.connected ? (
        <SeedanceSettings integration={integration} />
      ) : null}
    </>
  )
}
