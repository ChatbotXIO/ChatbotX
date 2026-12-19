"use client"

import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import type { ZaloPersonalAccountResource } from "../schema/resource"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"

/** "Reconnect" is offered whenever the account stopped, whatever the reason. */
export const canReconnectZaloPersonal = (
  account: Pick<ZaloPersonalAccountResource, "status">,
): boolean => account.status === "needs_reauth"

/**
 * The one "Reconnect" button of a stopped account. It does what the reason
 * calls for: an expired login opens the QR scan straight away (the stored
 * one can not work); anything else goes through `zaloPersonal.reconnect`,
 * which finds a working proxy, checks the stored login with Zalo and
 * resumes. A login Zalo refuses there opens the QR scan too; no working
 * proxy hands over to the proxy dialog (`onProxiesDead`), when given.
 */
export const useReconnectZaloPersonal = ({
  workspaceId,
  account,
  onScanAgain,
  onProxiesDead,
  onReconnected,
}: {
  workspaceId: string
  account: Pick<ZaloPersonalAccountResource, "id" | "lastError">
  onScanAgain: () => void
  onProxiesDead?: () => void
  onReconnected?: () => void
}) => {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const mutation = useMutation(
    orpc.zaloPersonalAPI.reconnect.mutationOptions({
      onSuccess: () => {
        toast.success(t("zaloPersonal.reconnected"))
        invalidateAccounts()
        invalidateInboxes()
        onReconnected?.()
      },
      onError: (error) => {
        const code = "code" in error ? error.code : null
        if (code === "zaloPersonalSessionExpired") {
          invalidateAccounts()
          // The QR scan opens right after: no need to say "press Reconnect".
          toast.error(t("zaloPersonal.signedOutScanQr"))
          onScanAgain()
          return
        }
        if (code === "zaloPersonalProxyFailed") {
          toast.error(t("zaloPersonal.proxy.noneWorking"))
          onProxiesDead?.()
          return
        }
        toast.error(error.message || t("zaloPersonal.errors.generic"))
      },
    }),
  )

  const reconnect = () => {
    if (account.lastError === "session_expired") {
      onScanAgain()
      return
    }
    mutation.mutate({ workspaceId, id: account.id })
  }

  return { reconnect, isPending: mutation.isPending }
}
