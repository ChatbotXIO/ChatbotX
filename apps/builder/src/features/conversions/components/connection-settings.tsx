"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { CapiCustomConnectForm } from "@/features/meta-conversions/components/capi-custom-connect-form"
import { useWorkspaceId } from "@/hooks/routing"
import { setConversionDestinationDatasetAction } from "../actions/destination"
import { connectionMethodLabelKey } from "../lib/destination-status"

const NUMERIC_ID = /^\d+$/

type Props = {
  destination: ConversionDestinationItem
  onChanged: () => void
}

function DatasetChange({ destination, onChanged }: Props) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [datasetId, setDatasetId] = useState("")
  const [confirming, setConfirming] = useState(false)
  const save = useAction(
    setConversionDestinationDatasetAction.bind(
      null,
      workspaceId,
      destination.integrationId,
    ),
    {
      onSuccess: () => {
        setConfirming(false)
        setDatasetId("")
        toast.success(t("conversions.drawer.technical.datasetSaved"))
        onChanged()
      },
      onError: () => {
        setConfirming(false)
        toast.error(t("conversions.error.actionFailed"))
      },
    },
  )
  const valid = NUMERIC_ID.test(datasetId.trim())

  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-medium text-sm">
        {t("conversions.drawer.technical.datasetTitle")}
      </h4>
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label={t("conversions.drawer.technical.datasetTitle")}
          className="max-w-60 font-mono"
          inputMode="numeric"
          onChange={(event) => setDatasetId(event.target.value)}
          value={datasetId}
        />
        <Button
          disabled={!valid || save.isPending}
          onClick={() => setConfirming(true)}
          type="button"
          variant="secondary"
        >
          {t("conversions.drawer.technical.datasetSave")}
        </Button>
      </div>
      <ConfirmDialog
        confirmLabel={t("conversions.drawer.technical.datasetSave")}
        description={t("conversions.drawer.technical.datasetWarning")}
        isPending={save.isPending}
        onConfirm={() => {
          if (destination.channel) {
            save.execute({
              channel: destination.channel,
              datasetId: datasetId.trim(),
            })
          }
        }}
        onOpenChange={setConfirming}
        open={confirming}
        title={t("conversions.drawer.technical.datasetTitle")}
      />
    </div>
  )
}

/** The stored facts of a destination's connection, read-only, one row each: shown once, in Edit connection. */
export function ConnectionFacts({
  destination,
}: {
  destination: ConversionDestinationItem
}) {
  const t = useTranslations()
  const format = useFormatter()
  const { details } = destination
  if (!details) {
    return null
  }
  const editor = details.lastEditor
  let editorLabel: string | null = null
  if (editor?.kind === "member") {
    editorLabel = editor.name
  } else if (editor?.kind === "api") {
    editorLabel = t("conversions.drawer.technical.editorApi")
  }
  const rows = [
    {
      label: t("conversions.drawer.technical.dataset"),
      value: details.datasetId ?? "—",
      mono: true,
    },
    {
      label: t("conversions.drawer.technical.method"),
      value: details.connectionMethod
        ? t(connectionMethodLabelKey[details.connectionMethod])
        : "—",
      mono: false,
    },
    {
      label: t("conversions.drawer.technical.lastEdited"),
      value:
        [
          editorLabel,
          details.settingsUpdatedAt
            ? format.dateTime(details.settingsUpdatedAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })
            : null,
        ]
          .filter((part) => part !== null)
          .join(" · ") || "—",
      mono: false,
    },
  ]
  return (
    <dl className="flex flex-col gap-2 text-sm">
      {rows.map(({ label, value, mono }) => (
        <div className="flex flex-wrap justify-between gap-2" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={mono ? "break-all font-mono" : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * Where a connected destination's events go, for a super admin: another dataset
 * ID with the same token, or a dataset ID and access token of their own. Shared
 * by Edit connection and the wizard's Connect step.
 */
export function DatasetOverrides({ destination, onChanged }: Props) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  if (!destination.channel) {
    return null
  }
  return (
    <div className="flex flex-col gap-5">
      <DatasetChange destination={destination} onChanged={onChanged} />
      <div className="flex flex-col gap-2">
        <h4 className="font-medium text-sm">
          {t("conversions.drawer.technical.customTitle")}
        </h4>
        <CapiCustomConnectForm
          channel={destination.channel}
          datasetId={null}
          integrationId={destination.integrationId}
          onConnected={onChanged}
          workspaceId={workspaceId}
        />
      </div>
    </div>
  )
}
