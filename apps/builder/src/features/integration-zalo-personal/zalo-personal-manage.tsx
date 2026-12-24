"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useQuery } from "@tanstack/react-query"
import {
  GlobeIcon,
  HistoryIcon,
  Loader2Icon,
  PlusCircleIcon,
  RefreshCwIcon,
} from "lucide-react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useState } from "react"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { InboxMarkReadOnOutboundSwitch } from "@/features/inboxes/components/inbox-mark-read-on-outbound-switch"
import { orpc } from "@/lib/orpc/query"
import {
  canReconnectZaloPersonal,
  useReconnectZaloPersonal,
} from "./components/use-reconnect-zalo-personal"
import { ZaloPersonalDisconnect } from "./components/zalo-personal-disconnect"
import { ZaloPersonalHistorySyncDialog } from "./components/zalo-personal-history-sync-dialog"
import {
  formatZaloProxyAddress,
  ZaloPersonalProxyDialog,
} from "./components/zalo-personal-proxy-dialog"
import { ZaloPersonalQrDialog } from "./components/zalo-personal-qr-dialog"
import { ZaloPersonalSyncOfferDialog } from "./components/zalo-personal-sync-offer-dialog"
import {
  ZALO_PERSONAL_CONNECT_PARAM,
  ZALO_PERSONAL_PROXY_PARAM,
} from "./lib/constants"
import type { ZaloPersonalAccountResource } from "./schema/resource"

type Status = ZaloPersonalAccountResource["status"]

const STATUS_KEYS = {
  connected: "zaloPersonal.status.connected",
  degraded: "zaloPersonal.status.connected",
  needs_reauth: "zaloPersonal.status.needsReauth",
  paused: "zaloPersonal.status.paused",
  disconnected: "zaloPersonal.status.disconnected",
} as const satisfies Record<Status, string>

export const ZALO_PERSONAL_LAST_ERROR_KEYS = {
  session_expired: "zaloPersonal.lastError.sessionExpired",
  session_replaced: "zaloPersonal.lastError.sessionReplaced",
  proxy_unreachable: "zaloPersonal.lastError.proxyUnreachable",
} as const satisfies Record<
  NonNullable<ZaloPersonalAccountResource["lastError"]>,
  string
>

/** Which dialog of the old-message-sync flow is open, for which account. */
type SyncStep =
  | { step: "offer"; accountId: string }
  | { step: "proxy"; accountId: string; next: "history" | null }
  | { step: "history"; accountId: string }

/** Drops `?proxy=` once its dialog opened, so a reload does not reopen it. */
const useClearProxyParam = () => {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  return useCallback(() => {
    const next = new URLSearchParams(searchParams.toString())
    next.delete(ZALO_PERSONAL_PROXY_PARAM)
    const query = next.toString()
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
  }, [router, pathname, searchParams])
}

export function ZaloPersonalManage({
  canCreate = true,
  workspaceId,
}: {
  canCreate?: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const searchParams = useSearchParams()
  const [qrOpen, setQrOpen] = useState(
    () => canCreate && searchParams.get(ZALO_PERSONAL_CONNECT_PARAM) === "1",
  )
  const accountsQuery = useQuery(
    orpc.zaloPersonalAPI.list.queryOptions({ input: { workspaceId } }),
  )
  const accounts = accountsQuery.data?.data ?? []
  const [syncStep, setSyncStep] = useState<SyncStep | null>(null)
  // A re-scan of an existing account goes through its own proxy.
  const [rescanAccountId, setRescanAccountId] = useState<string | null>(null)
  const clearProxyParam = useClearProxyParam()
  const proxyParam = searchParams.get(ZALO_PERSONAL_PROXY_PARAM)

  // `?proxy=<id>` (from the lost-connection dialog) opens that account's
  // proxy dialog once the list has it.
  useEffect(() => {
    if (proxyParam && accounts.some((account) => account.id === proxyParam)) {
      setSyncStep({ step: "proxy", accountId: proxyParam, next: null })
      clearProxyParam()
    }
  }, [proxyParam, accounts, clearProxyParam])

  const accountOf = (id: string) =>
    accounts.find((account) => account.id === id)
  const syncAccount = syncStep ? accountOf(syncStep.accountId) : undefined

  /** Old messages need a proxy: a channel without one is asked first. */
  const openHistory = (account: ZaloPersonalAccountResource) =>
    setSyncStep(
      account.proxy
        ? { step: "history", accountId: account.id }
        : { step: "offer", accountId: account.id },
    )

  const scanAgain = (accountId: string | null) => {
    setRescanAccountId(accountId)
    setQrOpen(true)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          label={t("fields.zaloPersonal.label")}
          render={
            <Button
              onClick={() => setQrOpen(true)}
              size="sm"
              variant="secondary"
            >
              <PlusCircleIcon className="h-4 w-4" />
              {t("actions.addFeature", {
                feature: t("fields.zaloPersonal.label"),
              })}
            </Button>
          }
        />
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("fields.name.label")}</TableHead>
              <TableHead>{t("zaloPersonal.statusLabel")}</TableHead>
              <TableHead>{t("inboxes.markReadOnOutbound.label")}</TableHead>
              <TableHead className="w-96" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((account) => (
              <AccountRow
                account={account}
                key={account.id}
                onOpenHistory={() => openHistory(account)}
                onOpenProxy={() =>
                  setSyncStep({
                    step: "proxy",
                    accountId: account.id,
                    next: null,
                  })
                }
                onScanAgain={() => scanAgain(account.id)}
                workspaceId={workspaceId}
              />
            ))}
            {accounts.length === 0 && (
              <TableRow>
                <TableCell colSpan={4}>
                  {accountsQuery.isPending ? (
                    <Loader2Icon className="animate-spin" />
                  ) : (
                    t("analytics.noData")
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <ZaloPersonalQrDialog
        accountId={rescanAccountId}
        // A newly connected account is asked about its old messages once,
        // straight away: the login already names the account, so this does
        // not wait for the account list to reload.
        onConnected={(login) => {
          if (!login.reconnected && login.accountId) {
            setSyncStep({ step: "offer", accountId: login.accountId })
          }
        }}
        onOpenChange={(open) => {
          setQrOpen(open)
          if (!open) {
            setRescanAccountId(null)
          }
        }}
        open={qrOpen}
        workspaceId={workspaceId}
      />

      <ZaloPersonalSyncOfferDialog
        onSkip={() => setSyncStep(null)}
        onSync={() =>
          syncStep &&
          setSyncStep(
            syncAccount?.proxy
              ? { step: "history", accountId: syncStep.accountId }
              : {
                  step: "proxy",
                  accountId: syncStep.accountId,
                  next: "history",
                },
          )
        }
        open={syncStep?.step === "offer"}
      />

      {syncStep?.step === "proxy" && syncAccount && (
        <ZaloPersonalProxyDialog
          account={syncAccount}
          onNeedsRescan={() => scanAgain(syncAccount.id)}
          onOpenChange={(open) => {
            if (!open) {
              setSyncStep(null)
            }
          }}
          onSaved={(saved) => {
            if (syncStep.next === "history") {
              setSyncStep({ step: "history", accountId: saved.id })
            }
          }}
          open
          workspaceId={workspaceId}
        />
      )}

      {syncStep?.step === "history" && (
        <ZaloPersonalHistorySyncDialog
          accountId={syncStep.accountId}
          onOpenChange={(open) => {
            if (!open) {
              setSyncStep(null)
            }
          }}
          onProxyRequired={() =>
            setSyncStep({
              step: "proxy",
              accountId: syncStep.accountId,
              next: "history",
            })
          }
          open
          workspaceId={workspaceId}
        />
      )}
    </div>
  )
}

function AccountRow({
  account,
  workspaceId,
  onScanAgain,
  onOpenHistory,
  onOpenProxy,
}: {
  account: ZaloPersonalAccountResource
  workspaceId: string
  onScanAgain: () => void
  onOpenHistory: () => void
  onOpenProxy: () => void
}) {
  const t = useTranslations()
  const needsReconnect = account.status === "needs_reauth"
  const proxyBroken = account.lastError === "proxy_unreachable"
  const reconnect = useReconnectZaloPersonal({
    workspaceId,
    account,
    onScanAgain,
    onProxiesDead: onOpenProxy,
  })

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2">
          <div className="min-w-0">
            <div className="font-medium">{account.name}</div>
            {account.phoneNumber && (
              <div className="text-muted-foreground text-xs">
                {account.phoneNumber}
              </div>
            )}
            <div className="text-muted-foreground text-xs">
              <ProxyRowLabel account={account} />
            </div>
          </div>
          <InboxContactCountCell inboxId={account.inboxId} />
        </div>
      </TableCell>
      <TableCell>
        <Badge variant={needsReconnect ? "destructive" : "secondary"}>
          {t(STATUS_KEYS[account.status])}
        </Badge>
        {needsReconnect && account.lastError && (
          <div className="mt-1 w-72 whitespace-normal text-muted-foreground text-xs">
            {t(ZALO_PERSONAL_LAST_ERROR_KEYS[account.lastError])}
          </div>
        )}
        {needsReconnect && proxyBroken && account.proxyRetryMinutes && (
          <div className="mt-1 w-72 whitespace-normal text-muted-foreground text-xs">
            {t("zaloPersonal.proxy.rowRetry", {
              minutes: account.proxyRetryMinutes,
            })}
          </div>
        )}
      </TableCell>
      <TableCell>
        <InboxMarkReadOnOutboundSwitch
          inboxId={account.inboxId}
          workspaceId={workspaceId}
        />
      </TableCell>
      <TableCell className="w-96">
        <div className="flex justify-end gap-2">
          <ChannelHealthSheet inboxId={account.inboxId} />
          {canReconnectZaloPersonal(account) && (
            <Button
              disabled={reconnect.isPending}
              onClick={reconnect.reconnect}
              size="sm"
              variant="outline"
            >
              {reconnect.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <RefreshCwIcon />
              )}
              {t("zaloPersonal.reconnect")}
            </Button>
          )}
          <Button
            onClick={onOpenProxy}
            size="sm"
            variant={proxyBroken ? "destructive" : "outline"}
          >
            <GlobeIcon />
            {t(
              proxyBroken
                ? "zaloPersonal.proxy.fix"
                : "zaloPersonal.proxy.open",
            )}
          </Button>
          <Button onClick={onOpenHistory} size="sm" variant="outline">
            <HistoryIcon />
            {t("zaloPersonal.historySync.open")}
          </Button>
          <ZaloPersonalDisconnect integrationId={account.id} />
        </div>
      </TableCell>
    </TableRow>
  )
}

/** "Proxy: host:port", with how many spares the list holds. */
function ProxyRowLabel({ account }: { account: ZaloPersonalAccountResource }) {
  const t = useTranslations()
  if (!account.proxy) {
    return t("zaloPersonal.proxy.rowNone")
  }
  const address = formatZaloProxyAddress(account.proxy)
  const spares = account.proxies.length - 1
  return spares > 0
    ? t("zaloPersonal.proxy.rowLabelWithSpares", { address, count: spares })
    : t("zaloPersonal.proxy.rowLabel", { address })
}
