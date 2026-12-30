"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { CONNECT_ERROR_QUERY_PARAM } from "@chatbotx.io/utils/connection"
import { Loader2Icon } from "lucide-react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { NoticeAlert } from "@/components/notice-alert"
import { SettingRow } from "@/components/setting-row"
import { DisconnectIntegrationDialog } from "@/features/common/components/disconnect-integration-dialog"
import { connectLeadConnectorAction } from "./actions/connect.action"
import { disconnectLeadConnectorAction } from "./actions/disconnect.action"
import { reconnectLeadConnectorAction } from "./actions/reconnect.action"
import { leadConnectorConnectErrorKey } from "./lib/connect-error"
import type { LeadConnectorLinkedStatus } from "./lib/load-lead-connector"

/** Long enough to act on: the app may have to be removed by hand. */
const REMOVAL_UNCONFIRMED_TOAST_MS = 30_000

// A degraded connection is still held, though calls to it may be failing. No
// Reconnect: an account that has the app cannot be chosen on the sign-in page.
const STATUS_KEYS = {
  connected: "leadConnector.connected",
  degraded: "leadConnector.connected",
  needs_reauth: "leadConnector.needsReconnect",
  paused: "leadConnector.paused",
} as const satisfies Record<LeadConnectorLinkedStatus, string>

type LeadConnectorManageProps = {
  workspaceId: string
  /** The integration's name in this workspace. */
  name: string
  /** Whether there are app keys to sign in with. */
  isConfigured: boolean
  connection: {
    status: LeadConnectorLinkedStatus
    accountName: string
  } | null
}

const onError = ({ error }: { error: { serverError?: string } }) => {
  if (error.serverError) {
    toast.error(error.serverError)
  }
}

/**
 * Why the sign-in that just returned here did not finish. The parameter leaves
 * the URL at once, so a reload or a later visit does not show the error again.
 */
const useConnectError = () => {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const raw = searchParams.get(CONNECT_ERROR_QUERY_PARAM)
  const [errorKey, setErrorKey] = useState(() =>
    raw === null ? null : leadConnectorConnectErrorKey(raw),
  )

  useEffect(() => {
    if (raw === null) {
      return
    }
    const params = new URLSearchParams(searchParams.toString())
    params.delete(CONNECT_ERROR_QUERY_PARAM)
    const query = params.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }, [raw, searchParams, pathname, router])

  return { errorKey, clearError: () => setErrorKey(null) }
}

export function LeadConnectorManage({
  workspaceId,
  name,
  isConfigured,
  connection,
}: LeadConnectorManageProps) {
  const t = useTranslations()
  const router = useRouter()
  const { errorKey, clearError } = useConnectError()
  const [isDisconnectOpen, setIsDisconnectOpen] = useState(false)

  const { execute: connect, isPending: isConnecting } = useAction(
    connectLeadConnectorAction.bind(null, workspaceId),
    { onError },
  )
  // Refused when the row is out of date, so read it again.
  const onRowError = (result: Parameters<typeof onError>[0]) => {
    onError(result)
    setIsDisconnectOpen(false)
    router.refresh()
  }
  const { execute: reconnect, isPending: isReconnecting } = useAction(
    reconnectLeadConnectorAction.bind(null, workspaceId),
    { onError: onRowError },
  )
  const { execute: disconnect, isPending: isDisconnecting } = useAction(
    disconnectLeadConnectorAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        setIsDisconnectOpen(false)
        // Advice such as "disconnect it first" is done with.
        clearError()
        if (data?.removalUnconfirmed) {
          toast.warning(t("leadConnector.removalUnconfirmed", { name }), {
            duration: REMOVAL_UNCONFIRMED_TOAST_MS,
          })
        } else {
          toast.success(t("messages.disconnectSuccess", { feature: name }))
        }
        router.refresh()
      },
      onError: onRowError,
    },
  )

  return (
    <div className="flex flex-col gap-4">
      {errorKey ? (
        <NoticeAlert
          dismissLabel={t("leadConnector.dismiss")}
          onDismiss={clearError}
          title={t("leadConnector.errorTitle", { name })}
          tone="destructive"
        >
          <p>{t(errorKey, { name })}</p>
        </NoticeAlert>
      ) : null}
      <SettingRow
        description={t("leadConnector.description", { name })}
        label={name}
      >
        {connection ? (
          <div className="flex flex-col items-start gap-2">
            <p className="wrap-break-word text-sm">
              {t(STATUS_KEYS[connection.status], {
                account: connection.accountName,
              })}
            </p>
            {connection.status === "needs_reauth" ? (
              <>
                <p className="text-muted-foreground text-sm">
                  {t("leadConnector.needsReconnectHint", { name })}
                </p>
                <Button
                  disabled={!isConfigured || isReconnecting}
                  onClick={() => {
                    clearError()
                    reconnect()
                  }}
                  size="sm"
                  variant="secondary"
                >
                  {isReconnecting && <Loader2Icon className="animate-spin" />}
                  {t("leadConnector.reconnect")}
                </Button>
              </>
            ) : null}
            <DisconnectIntegrationDialog
              description={t("leadConnector.disconnectConfirmation", { name })}
              featureLabel={name}
              isPending={isDisconnecting}
              onConfirm={() => disconnect()}
              onOpenChange={setIsDisconnectOpen}
              open={isDisconnectOpen}
            />
          </div>
        ) : (
          <Button
            disabled={!isConfigured || isConnecting}
            onClick={() => {
              clearError()
              connect()
            }}
            size="sm"
            variant="secondary"
          >
            {isConnecting && <Loader2Icon className="animate-spin" />}
            {t("actions.connect")}
          </Button>
        )}
      </SettingRow>
    </div>
  )
}
