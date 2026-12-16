"use client"

import { CONNECT_ERROR_QUERY_PARAM } from "@chatbotx.io/utils/connection"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useState } from "react"
import { NoticeAlert } from "@/components/notice-alert"

type ConnectErrorAlertProps = {
  title: string
  message: string
  dismissLabel: string
}

/**
 * Dismissible, translated reason an OAuth connect that just returned to this
 * page did not finish. Callers pick the copy; the Connect button on the page
 * is the single way to retry.
 */
export const ConnectErrorAlert = ({
  title,
  message,
  dismissLabel,
}: ConnectErrorAlertProps) => {
  const router = useRouter()
  const path = usePathname()
  const searchParams = useSearchParams()
  const [isDismissed, setIsDismissed] = useState(false)

  if (isDismissed) {
    return null
  }
  // Drop `?connect_error=` (keeping every other param, e.g. `?session=`) so a
  // refresh cannot resurrect a dismissed error.
  const clearParam = () => {
    const params = new URLSearchParams(searchParams?.toString() ?? "")
    params.delete(CONNECT_ERROR_QUERY_PARAM)
    const query = params.toString()
    router.replace(query ? `${path}?${query}` : path)
  }

  return (
    <NoticeAlert
      dismissLabel={dismissLabel}
      onDismiss={() => {
        setIsDismissed(true)
        clearParam()
      }}
      title={title}
      tone="destructive"
    >
      <p>{message}</p>
    </NoticeAlert>
  )
}
