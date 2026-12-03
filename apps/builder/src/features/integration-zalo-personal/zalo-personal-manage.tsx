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
  HistoryIcon,
  Loader2Icon,
  PlusCircleIcon,
  QrCodeIcon,
} from "lucide-react"
import { useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { AddChannelButton } from "@/features/inboxes/components/add-channel-button"
import { InboxMarkReadOnOutboundSwitch } from "@/features/inboxes/components/inbox-mark-read-on-outbound-switch"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateZaloPersonal } from "./components/use-invalidate-zalo-personal"
import { ZaloPersonalDisconnect } from "./components/zalo-personal-disconnect"
import { ZaloPersonalHistorySyncDialog } from "./components/zalo-personal-history-sync-dialog"
import { ZaloPersonalQrDialog } from "./components/zalo-personal-qr-dialog"
import { ZALO_PERSONAL_CONNECT_PARAM } from "./lib/constants"
import type { ZaloPersonalAccountResource } from "./schema/resource"

type Status = ZaloPersonalAccountResource["status"]

const STATUS_KEYS = {
  connected: "zaloPersonal.status.connected",
  degraded: "zaloPersonal.status.connected",
  needs_reauth: "zaloPersonal.status.needsReauth",
  paused: "zaloPersonal.status.paused",
  disconnected: "zaloPersonal.status.disconnected",
} as const satisfies Record<Status, string>

const LAST_ERROR_KEYS = {
  session_expired: "zaloPersonal.lastError.sessionExpired",
  session_replaced: "zaloPersonal.lastError.sessionReplaced",
} as const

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
  // A newly connected account is offered its old message sync once.
  const [newInboxId, setNewInboxId] = useState<string | null>(null)
  const [historyAccountId, setHistoryAccountId] = useState<string | null>(null)
  useEffect(() => {
    if (!newInboxId) {
      return
    }
    const account = accounts.find((item) => item.inboxId === newInboxId)
    if (account) {
      setNewInboxId(null)
      setHistoryAccountId(account.id)
    }
  }, [accounts, newInboxId])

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
                onOpenHistory={() => setHistoryAccountId(account.id)}
                onScanAgain={() => setQrOpen(true)}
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
        onConnected={(login) => {
          if (!login.reconnected && login.inboxId) {
            setNewInboxId(login.inboxId)
          }
        }}
        onOpenChange={setQrOpen}
        open={qrOpen}
        workspaceId={workspaceId}
      />

      {historyAccountId && (
        <ZaloPersonalHistorySyncDialog
          accountId={historyAccountId}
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
  account: ZaloPersonalAccountResource
  workspaceId: string
  onScanAgain: () => void
  onOpenHistory: () => void
}) {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const needsReconnect = account.status === "needs_reauth"

  const reconnect = useMutation(
    orpc.zaloPersonalAPI.reconnect.mutationOptions({
      onSuccess: () => {
        toast.success(t("zaloPersonal.reconnected"))
        invalidateAccounts()
        invalidateInboxes()
      },
      onError: (error) => {
        // An expired login can only be fixed by a new scan.
        if ("code" in error && error.code === "zaloPersonalSessionExpired") {
          toast.error(t("zaloPersonal.lastError.sessionExpired"))
          onScanAgain()
          return
        }
        toast.error(error.message || t("zaloPersonal.errors.generic"))
      },
    }),
  )

  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">{account.name}</div>
        {account.phoneNumber && (
          <div className="text-muted-foreground text-xs">
            {account.phoneNumber}
          </div>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={needsReconnect ? "destructive" : "secondary"}>
          {t(STATUS_KEYS[account.status])}
        </Badge>
        {needsReconnect && account.lastError && (
          <div className="mt-1 max-w-64 text-muted-foreground text-xs">
            {t(LAST_ERROR_KEYS[account.lastError])}
          </div>
        )}
      </TableCell>
      <TableCell>
        <InboxMarkReadOnOutboundSwitch
          inboxId={account.inboxId}
          workspaceId={workspaceId}
        />
      </TableCell>
      <TableCell className="flex w-96 justify-end gap-2">
        {needsReconnect && account.lastError === "session_replaced" && (
          <Button
            disabled={reconnect.isPending}
            onClick={() => reconnect.mutate({ workspaceId, id: account.id })}
            size="sm"
            variant="outline"
          >
            {reconnect.isPending && <Loader2Icon className="animate-spin" />}
            {t("zaloPersonal.reconnect")}
          </Button>
        )}
        {needsReconnect && (
          <Button onClick={onScanAgain} size="sm" variant="outline">
            <QrCodeIcon />
            {t("zaloPersonal.scanAgain")}
          </Button>
        )}
        <Button onClick={onOpenHistory} size="sm" variant="outline">
          <HistoryIcon />
          {t("zaloPersonal.historySync.open")}
        </Button>
        <ZaloPersonalDisconnect integrationId={account.id} />
      </TableCell>
    </TableRow>
  )
}
