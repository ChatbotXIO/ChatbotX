"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { isMetaSetup } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  CircleCheckIcon,
  type LucideIcon,
  PlugZapIcon,
  Settings2Icon,
  SettingsIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { CapiCustomConnectForm } from "@/features/meta-conversions/components/capi-custom-connect-form"
import { useWorkspaceId } from "@/hooks/routing"
import { type ConversionsAccess, disabledReasonFor } from "../lib/access"
import {
  canDisconnectDestination,
  connectionMethodLabelKey,
} from "../lib/destination-status"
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
  /** Opens Edit connection over the wizard. */
  onEditConnection: (destinationKey: string) => void
}

const connectionNeed = (access: ConversionsAccess) =>
  disabledReasonFor(access, "admin")

/** One way to connect: what it is, then its own button. */
function ConnectOption({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-col gap-1">
        <h3 className="flex items-center gap-2 font-medium text-sm">
          <Icon aria-hidden="true" className="size-4" />
          {title}
        </h3>
        <p className="text-muted-foreground text-sm">{description}</p>
      </div>
      <div className="mt-auto">{children}</div>
    </section>
  )
}

/**
 * Step 1 once connected: how it sends and to which dataset, and the way into
 * Edit connection, the one place the connection is changed or disconnected.
 */
function ConnectedState({
  destination,
  onEditConnection,
}: {
  destination: ConversionDestinationItem
  onEditConnection: (destinationKey: string) => void
}) {
  const t = useTranslations()
  const details = destination.details
  const facts = [
    details?.connectionMethod
      ? t(connectionMethodLabelKey[details.connectionMethod])
      : null,
    details?.datasetId
      ? `${t("conversions.drawer.technical.dataset")} ${details.datasetId}`
      : null,
  ].filter((fact) => fact !== null)

  return (
    <div className="flex flex-col items-start gap-4">
      <div className="flex items-start gap-2">
        <CircleCheckIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400"
        />
        <div className="flex flex-col gap-0.5">
          <p className="font-medium text-sm">
            {t("conversions.wizard.connect.connected")}
          </p>
          {facts.length > 0 ? (
            <p className="text-muted-foreground text-sm">{facts.join(" · ")}</p>
          ) : null}
        </div>
      </div>
      {destination.channel && canDisconnectDestination(destination) ? (
        <Button
          onClick={() => onEditConnection(destination.destinationKey)}
          size="sm"
          type="button"
          variant="outline"
        >
          <Settings2Icon aria-hidden="true" />
          {t("conversions.destinations.actions.edit")}
        </Button>
      ) : null}
    </div>
  )
}

/** Step 1: the channel's own Connect, with a collapsed "use my own dataset" option. */
export function ConnectStep({
  destination,
  whatsapp,
  onChanged,
  onEditConnection,
}: StepProps) {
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
      <ConnectedState
        destination={destination}
        onEditConnection={onEditConnection}
      />
    )
  }

  const failureCode = step?.detail.failureCode
  const failureKey = `metaConversions.connectResult.errors.${failureCode}`
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">
        {t("conversions.connect.what")}
      </p>
      {reason === "connectFailed" ? (
        <p className="text-destructive text-sm" role="alert">
          {typeof failureCode === "string" && t.has(failureKey)
            ? t(failureKey)
            : t("conversions.reasonHelp.connectFailed")}
        </p>
      ) : null}
      {/* Two ways to connect, side by side as on the old Ads tab: nothing hidden. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <ConnectOption
          description={t("metaConversions.connect.description")}
          icon={PlugZapIcon}
          title={t("metaConversions.connect.title")}
        >
          <DestinationConnectButton
            destination={destination}
            disabled={disabledReason !== null}
            isReconnect={reason === "reconnect"}
            label={reason === "reconnect" ? undefined : t("actions.connect")}
            whatsapp={whatsapp}
            whatsappReturnParams={{
              destination: destination.destinationKey,
              step: "connect",
            }}
          />
        </ConnectOption>
        <ConnectOption
          description={t("metaConversions.methods.custom.description")}
          icon={SettingsIcon}
          title={t("metaConversions.methods.custom.title")}
        >
          {disabledReason === null && destination.channel ? (
            <CapiCustomConnectForm
              channel={destination.channel}
              datasetId={null}
              integrationId={destination.integrationId}
              onConnected={onChanged}
              workspaceId={workspaceId}
            />
          ) : null}
        </ConnectOption>
      </div>
      <DisabledReasonHint reason={disabledReason} />
    </div>
  )
}
