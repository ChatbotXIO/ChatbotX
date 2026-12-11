"use client"

import { useTranslations } from "next-intl"
import { use } from "react"
import { SettingRow } from "@/components/setting-row"
import { ElevenLabsConnectDialog } from "./elevenlabs-connect-dialog"
import { ElevenLabsDisconnectDialog } from "./elevenlabs-disconnect-dialog"
import { ElevenLabsSettings } from "./elevenlabs-settings"
import type { findIntegrationElevenLabs } from "./queries"

type ElevenLabsConnectProps = {
  promises: Promise<[Awaited<ReturnType<typeof findIntegrationElevenLabs>>]>
}

export const ElevenLabsConnect = ({ promises }: ElevenLabsConnectProps) => {
  const [integration] = use(promises)
  const t = useTranslations()

  return (
    <>
      <SettingRow
        description={t("elevenlabs.connect.description")}
        label={t("elevenlabs.connect.label")}
      >
        {integration.connected ? (
          <ElevenLabsDisconnectDialog />
        ) : (
          <ElevenLabsConnectDialog />
        )}
      </SettingRow>
      {integration.connected ? (
        <ElevenLabsSettings integration={integration} />
      ) : null}
    </>
  )
}
