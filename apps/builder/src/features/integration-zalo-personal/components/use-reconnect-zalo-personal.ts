"use client"

import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import type { ZaloPersonalAccountResource } from "../schema/resource"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"

/**
 * Whether "Reconnect" can resume the account: it stopped for any reason but
 * an expired login, which only a new QR scan fixes.
 */
export const canReconnectZaloPersonal = (
  account: Pick<ZaloPersonalAccountResource, "status" | "lastError">,
): boolean =>
  account.status === "needs_reauth" && account.lastError !== "session_expired"

/**
 * "Reconnect" (`zaloPersonal.reconnect`): finds a working proxy of the
 * account's list, checks its login with Zalo and resumes it. An expired
 * login opens the QR scan instead.
 */
export const useReconnectZaloPersonal = ({
  onScanAgain,
  onReconnected,
}: {
  onScanAgain: () => void
  onReconnected?: () => void
}) => {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  return useMutation(
    orpc.zaloPersonalAPI.reconnect.mutationOptions({
      onSuccess: () => {
        toast.success(t("zaloPersonal.reconnected"))
        invalidateAccounts()
        invalidateInboxes()
        onReconnected?.()
      },
      onError: (error) => {
        const code = "code" in error ? error.code : null
        // An expired login can only be fixed by a new scan.
        if (code === "zaloPersonalSessionExpired") {
          invalidateAccounts()
          toast.error(t("zaloPersonal.lastError.sessionExpired"))
          onScanAgain()
          return
        }
        if (code === "zaloPersonalProxyFailed") {
          toast.error(t("zaloPersonal.proxy.noneWorking"))
          return
        }
        toast.error(error.message || t("zaloPersonal.errors.generic"))
      },
    }),
  )
}
