"use client"

import type { MetaCapiEventChannel } from "@chatbotx.io/database/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { connectCustomCapiAction } from "../actions/connect-custom-capi.action"

type CapiCustomConnectFormProps = {
  workspaceId: string
  integrationId: string
  datasetId: string | null
  channel: MetaCapiEventChannel
  /** Runs after a successful connect, for callers that read the state through a query. */
  onConnected?: () => void
}

/**
 * Paste your own dataset id and access token: a button that reveals the two
 * fields (admins who already hold a system-user token). Used by the integration
 * tab's connect card and by the Conversions setup wizard.
 */
export function CapiCustomConnectForm({
  workspaceId,
  integrationId,
  datasetId,
  channel,
  onConnected,
}: CapiCustomConnectFormProps) {
  const t = useTranslations()
  const router = useRouter()
  const [showForm, setShowForm] = useState(false)
  const [datasetInput, setDatasetInput] = useState(datasetId ?? "")
  const [tokenInput, setTokenInput] = useState("")

  const connectCustom = useAction(
    connectCustomCapiAction.bind(null, workspaceId, integrationId),
    {
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("metaConversions.errors.saveFailed"))
      },
      onSuccess: () => {
        setTokenInput("")
        toast.success(t("metaConversions.connected"))
        router.refresh()
        onConnected?.()
      },
    },
  )

  const isComplete =
    datasetInput.trim().length > 0 && tokenInput.trim().length > 0

  if (!showForm) {
    return (
      <Button
        onClick={() => setShowForm(true)}
        type="button"
        variant="secondary"
      >
        {t("metaConversions.methods.custom.start")}
      </Button>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <Input
        className="font-mono"
        onChange={(event) => setDatasetInput(event.target.value)}
        placeholder={t("metaConversions.datasetIdPlaceholder")}
        value={datasetInput}
      />
      <Input
        onChange={(event) => setTokenInput(event.target.value)}
        placeholder={t("metaConversions.accessTokenPlaceholder")}
        type="password"
        value={tokenInput}
      />
      <div>
        <Button
          disabled={connectCustom.isPending || !isComplete}
          onClick={() =>
            connectCustom.execute({
              channel,
              datasetId: datasetInput.trim(),
              accessToken: tokenInput.trim(),
            })
          }
          type="button"
        >
          {connectCustom.isPending ? (
            <Loader2Icon className="animate-spin" />
          ) : null}
          {t("metaConversions.methods.custom.connect")}
        </Button>
      </div>
    </div>
  )
}
