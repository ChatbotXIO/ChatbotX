"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { isMetaSetup } from "@chatbotx.io/business/conversions/setup-vocabulary"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { CapiCustomConnectForm } from "@/features/meta-conversions/components/capi-custom-connect-form"
import { useWorkspaceId } from "@/hooks/routing"
import { type ConversionsAccess, disabledReasonFor } from "../lib/access"
import { ConnectExplanation } from "./connect-explanation"
import { useConversionsAccess } from "./conversions-access-provider"
import {
  DestinationConnectButton,
  type WhatsappConnectData,
} from "./destination-connect-button"
import { DisabledReasonHint } from "./disabled-reason-hint"

type StepProps = {
  destination: ConversionDestinationItem
  whatsapp: WhatsappConnectData
  onChanged: () => void
}

const connectionNeed = (access: ConversionsAccess) =>
  disabledReasonFor(access, "admin")

/** Step 1: the channel's own Connect, with a collapsed "use my own dataset" option. */
export function ConnectStep({ destination, whatsapp, onChanged }: StepProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const step = isMetaSetup(destination.setup)
    ? destination.setup.steps.find(({ key }) => key === "connect")
    : undefined
  const reason = step?.reasonCode ?? null
  const disabledReason = connectionNeed(access)

  if (reason === "channelUnsupported") {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground text-sm">
          {t("conversions.wizard.connect.unsupported")}
        </p>
        <Link
          className="text-primary text-sm underline"
          href={`/channels/create?channel=instagram-facebook&workspaceId=${workspaceId}`}
        >
          {t("metaConversions.connectViaFacebook")}
        </Link>
      </div>
    )
  }
  if (reason === "whatsappNotConfigured") {
    return (
      <p className="text-muted-foreground text-sm">
        {t("conversions.wizard.connect.notConfigured")}
      </p>
    )
  }
  if (step?.status === "done") {
    return (
      <p className="text-sm">{t("conversions.wizard.connect.connected")}</p>
    )
  }

  const failureCode = step?.detail.failureCode
  const failureKey = `metaConversions.connectResult.errors.${failureCode}`
  return (
    <div className="flex flex-col gap-4">
      <ConnectExplanation channel={destination.channel} />
      {reason === "connectFailed" ? (
        <p className="text-destructive text-sm" role="alert">
          {typeof failureCode === "string" && t.has(failureKey)
            ? t(failureKey)
            : t("conversions.reasonHelp.connectFailed")}
        </p>
      ) : null}
      <div className="flex flex-col items-start gap-1">
        <DestinationConnectButton
          destination={destination}
          disabled={disabledReason !== null}
          isReconnect={reason === "reconnect"}
          label={reason === "reconnect" ? undefined : t("actions.connect")}
          onChanged={onChanged}
          whatsapp={whatsapp}
        />
        <DisabledReasonHint reason={disabledReason} />
      </div>
      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1 text-muted-foreground text-sm hover:text-foreground">
          <ChevronDownIcon aria-hidden="true" className="size-4" />
          {t("conversions.wizard.connect.advanced")}
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3">
          {disabledReason === null && destination.channel ? (
            <CapiCustomConnectForm
              channel={destination.channel}
              datasetId={null}
              integrationId={destination.integrationId}
              onConnected={onChanged}
              workspaceId={workspaceId}
            />
          ) : (
            <DisabledReasonHint reason={disabledReason} />
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
