"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { hasConnection } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { ChevronDownIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { CapiCustomConnectForm } from "@/features/meta-conversions/components/capi-custom-connect-form"
import { useWorkspaceId } from "@/hooks/routing"
import { setConversionDestinationDatasetAction } from "../actions/destination"
import { disabledReasonFor } from "../lib/access"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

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

const METHOD_LABEL_KEY = {
  facebookLogin: "conversions.drawer.technical.methodFacebookLogin",
  customDataset: "conversions.drawer.technical.methodCustomDataset",
  dedicatedToken: "conversions.drawer.technical.methodDedicatedToken",
  channelLogin: "conversions.drawer.technical.methodChannelLogin",
} as const

/** The stored facts of the destination's settings: read-only, one row each. */
function DetailRows({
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
        ? t(METHOD_LABEL_KEY[details.connectionMethod])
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

/** Collapsed "Technical details": only super admins change where events go, so the actions sit here. */
export function TechnicalDetails({ destination, onChanged }: Props) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const disabledReason = disabledReasonFor(access, "admin")

  return (
    <Collapsible>
      <CollapsibleTrigger className="flex items-center gap-1 font-medium text-sm">
        <ChevronDownIcon aria-hidden="true" className="size-4" />
        {t("conversions.drawer.technical.title")}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-5 pt-3">
        <DetailRows destination={destination} />
        {disabledReason !== null || !destination.channel ? (
          <DisabledReasonHint reason={disabledReason} />
        ) : null}
        {disabledReason === null &&
        destination.channel &&
        hasConnection(destination.setup) ? (
          <>
            <DatasetChange destination={destination} onChanged={onChanged} />
            <p className="text-muted-foreground text-sm">
              {t("conversions.drawer.technical.testModeHint")}
            </p>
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
          </>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}
