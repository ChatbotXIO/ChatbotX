"use client"

import type { SocialProvider } from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import {
  CONNECTION_STATE_STATUS,
  type ConnectionInbox,
  LOGIN_STATUS_TONES,
} from "../lib/connections"
import { ConnectFlowButton } from "./connect-flow-button"
import { ProviderAvatar } from "./provider-avatar"

/**
 * An inbox of the network that has no publish row: who it is, whether it can
 * be used and, when it cannot, Reconnect through the network's connect flow.
 */
export const ConnectInboxRow = ({
  canReconnect,
  inbox,
  provider,
  workspaceId,
}: {
  canReconnect: boolean
  inbox: ConnectionInbox
  provider: SocialProvider
  workspaceId: string
}) => {
  const t = useTranslations()
  const status = CONNECTION_STATE_STATUS[inbox.state]

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <ProviderAvatar avatar={null} className="size-10" provider={provider} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="truncate font-medium text-sm">{inbox.name}</p>
        <span
          className={cn(
            "inline-flex rounded-full px-2.5 py-0.5 font-medium text-xs",
            LOGIN_STATUS_TONES[status],
          )}
        >
          {t(`posts.connect.status.${status}`)}
        </span>
      </div>
      {canReconnect && inbox.state !== "connected" ? (
        <div className="ms-auto shrink-0">
          <ConnectFlowButton
            ariaLabel={t("posts.connect.reconnectName", {
              label: t("posts.connect.reconnect"),
              name: inbox.name,
            })}
            label={t("posts.connect.reconnect")}
            provider={provider}
            variant="default"
            workspaceId={workspaceId}
          />
        </div>
      ) : null}
    </li>
  )
}
