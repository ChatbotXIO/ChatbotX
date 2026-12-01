"use client"

import {
  channelPostConnectionStates,
  type SocialProvider,
} from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import {
  type ConnectionInbox,
  isInboxProvider,
  LOGIN_STATUS_TONES,
} from "../lib/connections"
import { ConnectFlowButton } from "./connect-flow-button"
import { ProviderAvatar } from "./provider-avatar"
import { ReconnectButton } from "./reconnect-button"

/**
 * An inbox of the network that has no publish row: who it is, whether it can
 * be used and, when it cannot, Reconnect: the inbox's own reconnect action when
 * its integration is known (it picks the right login, e.g. Instagram through
 * Facebook), the network's connect flow otherwise (TikTok).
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
  const status: keyof typeof LOGIN_STATUS_TONES =
    inbox.state === channelPostConnectionStates.enum.needsReauthorization
      ? "needsReauth"
      : inbox.state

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
          {isInboxProvider(provider) && inbox.integrationId ? (
            <ReconnectButton
              disabled={false}
              integrationId={inbox.integrationId}
              label={t("posts.connect.reconnect")}
              name={inbox.name}
              provider={provider}
              workspaceId={workspaceId}
            />
          ) : (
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
          )}
        </div>
      ) : null}
    </li>
  )
}
