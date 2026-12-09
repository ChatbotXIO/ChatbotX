"use client"

import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import {
  clearConnectSessionParam,
  mountRestoreToast,
} from "@/lib/connect-session-restore"
import type { WhatsappSessionResult } from "../libs/session-result"

/**
 * Shows the result of a reconnect or CAPI connect session once, on the page
 * the callback (or a failed start) returned to. `onChanged` refreshes what the session changed.
 */
export function useWhatsappSessionToast<T extends object>(
  restored: WhatsappSessionResult<T> | undefined,
  options: {
    successMessage: string
    /** Reloads what the session changed; a failure changes state too (the server records it). */
    onChanged: () => void
    /** More return-page parameters to drop with the session's, once their surface has reopened. */
    clearParams?: readonly string[]
  },
) {
  const t = useTranslations()
  const router = useRouter()
  const shown = useRef(false)
  const { successMessage, onChanged, clearParams } = options
  useEffect(() => {
    if (!restored || shown.current) {
      return
    }
    shown.current = true
    clearConnectSessionParam(router, clearParams)
    if (restored.status === "cancelled") {
      return
    }
    onChanged()
    if (restored.status === "completed") {
      mountRestoreToast(() => toast.success(successMessage))
      router.refresh()
      return
    }
    let error =
      restored.errorMessage ??
      t("messages.connectFailed", { feature: "Whatsapp" })
    if (restored.startErrorKey) {
      error = t(restored.startErrorKey)
    }
    mountRestoreToast(() => toast.error(error))
  }, [restored, onChanged, router, successMessage, clearParams, t])
}
