"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { UpdateTokenDialog } from "@/features/channel-connect/components/manual-token-connect/update-token-dialog"
import { CONNECT_CHANNEL_REGISTRY } from "@/features/channel-connect/lib/registry"
import { useWorkspaceId } from "@/hooks/routing"
import type { IntegrationMessengerListItem } from "../queries"
import { MessengerReconnect } from "./messenger-reconnect"

/** The query parameter a reconnect of a System User Page lands with: the Page whose Update token dialog opens. */
export const UPDATE_TOKEN_PARAM = "updateToken"

type MessengerTokenActionsProps = {
  integrationMessenger: IntegrationMessengerListItem
  /** Opens the dialog on mount (the deep link from a reconnect that could not log in). */
  openUpdateByDefault?: boolean
}

/**
 * The Page's way to get a fresh token: a System User Page replaces its pasted
 * token (primary when the token no longer works); a Facebook-login Page logs in
 * again, or can switch to a System User token.
 */
export function MessengerTokenActions({
  integrationMessenger,
  openUpdateByDefault = false,
}: MessengerTokenActionsProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [open, setOpen] = useState(openUpdateByDefault)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next && openUpdateByDefault) {
      // The deep link did its job: drop it so a reload does not reopen the dialog.
      const params = new URLSearchParams(searchParams)
      params.delete(UPDATE_TOKEN_PARAM)
      router.replace(params.size > 0 ? `${pathname}?${params}` : pathname)
    }
  }
  const isSystemUser = integrationMessenger.connectedWith === "system_user"

  return (
    <>
      {isSystemUser ? (
        <Button
          onClick={() => setOpen(true)}
          size="sm"
          variant={
            integrationMessenger.tokenRefreshError ? "default" : "secondary"
          }
        >
          {t("messenger.systemUser.updateToken")}
        </Button>
      ) : (
        <>
          <MessengerReconnect integrationMessenger={integrationMessenger} />
          <Button onClick={() => setOpen(true)} size="sm" variant="ghost">
            {t("messenger.systemUser.switchToSystemUser")}
          </Button>
        </>
      )}
      <UpdateTokenDialog
        config={CONNECT_CHANNEL_REGISTRY.messenger.manualTokenConnect}
        integration={integrationMessenger}
        mode={isSystemUser ? "update" : "switch"}
        onOpenChange={handleOpenChange}
        open={open}
        workspaceId={workspaceId}
      />
    </>
  )
}
