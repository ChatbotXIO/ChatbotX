"use client"

import { useRouter, useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { toast } from "sonner"
import {
  type CapiConnectResult,
  readCapiConnectResult,
} from "@/features/meta-conversions/lib/capi-connect-result"

const CAPI_CONNECT_PARAMS = ["capiConnect", "capiReason"] as const
/** Conversions deep-link step: a successful connect moves on, so a reload must not reopen the Connect step. */
const WIZARD_STEP_PARAM = "step"

/**
 * Surfaces the outcome of the dedicated Conversions API connect when the OAuth
 * callback redirects back to Conversions with `?capiConnect=success|error`, then
 * strips those params (and, after a success, the wizard `step`) so a refresh does not repeat the toast. Mirrors
 * `useChannelReconnectResult`.
 */
export function useCapiConnectResult(
  /** Called with the outcome before the params are stripped, so a page can reload what the connect changed. */
  onResult?: (result: CapiConnectResult) => void,
) {
  const t = useTranslations("metaConversions")
  const searchParams = useSearchParams()
  const router = useRouter()
  const onResultRef = useRef(onResult)
  onResultRef.current = onResult

  useEffect(() => {
    const result = readCapiConnectResult(searchParams)
    if (!result) {
      return
    }

    const params = new URLSearchParams(searchParams.toString())
    for (const name of CAPI_CONNECT_PARAMS) {
      params.delete(name)
    }
    if (result.status === "success") {
      params.delete(WIZARD_STEP_PARAM)
    }
    const queryString = params.size > 0 ? `?${params.toString()}` : ""

    const timer = setTimeout(() => {
      onResultRef.current?.(result)
      if (result.status === "success") {
        toast.success(t("connect.success"))
      } else {
        toast.error(t(`connectResult.errors.${result.reason}`))
      }
      router.replace(`${window.location.pathname}${queryString}`, {
        scroll: false,
      })
    }, 0)

    return () => clearTimeout(timer)
  }, [searchParams, t, router])
}
