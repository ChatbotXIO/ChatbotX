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
import { useMutation, useQuery } from "@tanstack/react-query"
import {
  GlobeIcon,
  HistoryIcon,
  Loader2Icon,
  PlusCircleIcon,
  RefreshCwIcon,
} from "lucide-react"
import { useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { ChannelHealthSheet } from "@/features/inboxes/components/channel-health/channel-health-sheet"
import { InboxContactCountCell } from "@/features/inboxes/components/inbox-contact-count"
import { InboxMarkReadOnOutboundSwitch } from "@/features/inboxes/components/inbox-mark-read-on-outbound-switch"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import { TiktokPersonalDisconnect } from "./components/tiktok-personal-disconnect"
import { TiktokPersonalHistorySyncDialog } from "./components/tiktok-personal-history-sync-dialog"
import { TiktokPersonalProxyDialog } from "./components/tiktok-personal-proxy-dialog"
import { formatTiktokProxyAddress } from "./components/tiktok-personal-proxy-input"
import { TiktokPersonalQrDialog } from "./components/tiktok-personal-qr-dialog"
import { useInvalidateTiktokPersonal } from "./components/use-invalidate-tiktok-personal"
import { TIKTOK_PERSONAL_CONNECT_PARAM } from "./lib/constants"
import type { TiktokPersonalAccountResource } from "./schema/resource"

type Status = TiktokPersonalAccountResource["status"]

const STATUS_KEYS = {
  connected: "tiktokPersonal.status.connected",
  degraded: "tiktokPersonal.status.connected",
  needs_reauth: "tiktokPersonal.status.needsReauth",
  paused: "tiktokPersonal.status.paused",
  disconnected: "tiktokPersonal.status.disconnected",
} as const satisfies Record<Status, string>

const LAST_ERROR_KEYS = {
  session_expired: "tiktokPersonal.lastError.sessionExpired",
  proxy_unreachable: "tiktokPersonal.lastError.proxyUnreachable",
} as const satisfies Record<
  NonNullable<TiktokPersonalAccountResource["lastError"]>,
  string
>

export function TiktokPersonalManage({
  canCreate = true,
  workspaceId,
}: {
  canCreate?: boolean
  workspaceId: string
}) {
  const t = useTranslations()
  const searchParams = useSearchParams()
  const [qrOpen, setQrOpen] = useState(
    () => canCreate && searchParams.get(TIKTOK_PERSONAL_CONNECT_PARAM) === "1",
  )
  // A re-scan goes through the account's own proxies.
  const [rescanAccount, setRescanAccount] =
    useState<TiktokPersonalAccountResource | null>(null)
  const openQr = (account: TiktokPersonalAccountResource | null) => {
    setRescanAccount(account)
    setQrOpen(true)
  }
  // The account whose old message sync dialog is open.
  const [historyAccountId, setHistoryAccountId] = useState<string | null>(null)
  const accountsQuery = useQuery(
    orpc.tiktokPersonalAPI.list.queryOptions({ input: { workspaceId } }),
  )
  const accounts = accountsQuery.data?.data ?? []

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end gap-2">
        <AddChannelButton
          canCreate={canCreate}
          label={t("fields.tiktokPersonal.label")}
          render={
            <Button onClick={() => openQr(null)} size="sm" variant="secondary">
              <PlusCircleIcon className="h-4 w-4" />
              {t("actions.addFeature", {
                feature: t("fields.tiktokPersonal.label"),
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
              <TableHead>{t("tiktokPersonal.statusLabel")}</TableHead>
              <TableHead>{t("tiktokPersonal.proxy.column")}</TableHead>
              <TableHead>{t("inboxes.markReadOnOutbound.label")}</TableHead>
              <TableHead className="w-96" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((account) => (
              <AccountRow
                account={account}
                key={account.id}
                onOpenHistory={() => setHistoryAccountId(account.id)}
                onScanAgain={() => openQr(account)}
                workspaceId={workspaceId}
              />
            ))}
            {accounts.length === 0 && (
              <TableRow>
                <TableCell colSpan={5}>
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

      <TiktokPersonalQrDialog
        // Remounted per account: the proxy step depends on it.
        key={rescanAccount?.id ?? "new"}
        // A newly connected account is offered its old messages once, straight
        // away: the login already names the account.
        onConnected={(login) => {
          if (!login.reconnected && login.accountId) {
            setHistoryAccountId(login.accountId)
          }
        }}
        onOpenChange={setQrOpen}
        open={qrOpen}
        rescanAccount={rescanAccount}
        workspaceId={workspaceId}
      />

      {historyAccountId && (
        <TiktokPersonalHistorySyncDialog
          accountId={historyAccountId}
          onNeedsRescan={() =>
            openQr(
              accounts.find((account) => account.id === historyAccountId) ??
                null,
            )
          }
          onOpenChange={(open) => {
            if (!open) {
              setHistoryAccountId(null)
            }
          }}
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
}: {
  account: TiktokPersonalAccountResource
  workspaceId: string
  onScanAgain: () => void
  onOpenHistory: () => void
}) {
  const t = useTranslations()
  const [proxyOpen, setProxyOpen] = useState(false)
  const needsReconnect = account.status === "needs_reauth"
  const proxyDead = account.lastError === "proxy_unreachable"
  const invalidateAccounts = useInvalidateTiktokPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const reconnect = useMutation(
    orpc.tiktokPersonalAPI.reconnect.mutationOptions({
      onSuccess: () => {
        toast.success(t("tiktokPersonal.reconnected"))
        invalidateAccounts()
        invalidateInboxes()
      },
      // A login TikTok refuses can only be fixed by a new scan.
      onError: () => onScanAgain(),
    }),
  )

  /** A dead session needs a QR scan; anything else tries the stored login. */
  const onReconnect = () => {
    if (account.lastError === "session_expired") {
      onScanAgain()
      return
    }
    reconnect.mutate({ workspaceId, id: account.id })
  }

  return (
    <TableRow>
      <TableCell>
        <div className="flex items-center gap-2">
          <div className="min-w-0">
            <div className="font-medium">{account.name}</div>
            {account.username && (
              <div className="text-muted-foreground text-xs">
                @{account.username}
              </div>
            )}
          </div>
          <InboxContactCountCell inboxId={account.inboxId} />
        </div>
      </TableCell>
      <TableCell>
        <Badge
          variant={needsReconnect || proxyDead ? "destructive" : "secondary"}
        >
          {t(STATUS_KEYS[account.status])}
        </Badge>
        {(needsReconnect || proxyDead) && account.lastError && (
          <div className="mt-1 w-72 whitespace-normal text-muted-foreground text-xs">
            {t(LAST_ERROR_KEYS[account.lastError])}
          </div>
        )}
      </TableCell>
      <TableCell className="font-mono text-xs">
        {account.proxy ? (
          <span>
            {formatTiktokProxyAddress(account.proxy)}
            {account.proxies.length > 1 && (
              <span className="text-muted-foreground">
                {" "}
                {t("tiktokPersonal.proxy.spares", {
                  count: account.proxies.length - 1,
                })}
              </span>
            )}
          </span>
        ) : (
          <span className="font-sans text-destructive">
            {t("tiktokPersonal.proxy.missing")}
          </span>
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
          {needsReconnect && (
            <Button
              disabled={reconnect.isPending}
              onClick={onReconnect}
              size="sm"
              variant="outline"
            >
              {reconnect.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <RefreshCwIcon />
              )}
              {t("tiktokPersonal.reconnect")}
            </Button>
          )}
          <Button onClick={onOpenHistory} size="sm" variant="outline">
            <HistoryIcon />
            {t("tiktokPersonal.historySync.open")}
          </Button>
          <Button
            onClick={() => setProxyOpen(true)}
            size="sm"
            variant={proxyDead || !account.proxy ? "destructive" : "outline"}
          >
            <GlobeIcon />
            {t("tiktokPersonal.proxy.edit")}
          </Button>
          <TiktokPersonalDisconnect integrationId={account.id} />
        </div>
        <TiktokPersonalProxyDialog
          account={account}
          onNeedsRescan={onScanAgain}
          onOpenChange={setProxyOpen}
          open={proxyOpen}
          workspaceId={workspaceId}
        />
      </TableCell>
    </TableRow>
  )
}
