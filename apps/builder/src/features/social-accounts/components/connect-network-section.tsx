"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import { ProviderNetworkIcon } from "@/features/social-accounts/components/provider-avatar"
import {
  type InboxNetworkGroup,
  isInboxProvider,
  PROVIDER_LABELS,
} from "../lib/connections"
import { ConnectFlowButton } from "./connect-flow-button"
import { ConnectInboxRow } from "./connect-inbox-row"
import { ConnectPageRow } from "./connect-page-row"

/**
 * One network with its inboxes, and Connect (also how another one is added or
 * one that is off comes back). Only a super admin connects, a blocked
 * workspace is read-only, and a channel the tenant hides is not offered.
 */
export const ConnectNetworkSection = ({
  canManage,
  creatable,
  group,
  onRetryConnections,
  readOnly,
  workspaceId,
}: {
  canManage: boolean
  /** The channel-visibility policy still lets this workspace create the network's channel. */
  creatable: boolean
  group: InboxNetworkGroup
  /** Set when the connection states could not be read: an empty list is then unknown, not empty. */
  onRetryConnections?: () => void
  readOnly: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const { provider } = group
  const headingId = `connect-${provider}`
  const canConnect = canManage && !readOnly && creatable
  const isEmpty =
    group.destinations.length === 0 && group.connections.length === 0
  const label = PROVIDER_LABELS[provider]

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-2xl border bg-card px-5 py-4"
    >
      <header className="flex flex-wrap items-center gap-3">
        <h2
          className="me-auto flex items-center gap-2 font-semibold text-base"
          id={headingId}
        >
          <ProviderNetworkIcon
            className="size-4"
            decorative
            provider={provider}
          />
          {label}
        </h2>
        {canConnect ? (
          <ConnectFlowButton
            label={t("posts.connect.connectNetwork", { network: label })}
            provider={provider}
            variant="outline"
            workspaceId={workspaceId}
          />
        ) : null}
      </header>
      {provider === "tiktok" ? (
        <p className="pt-1 text-muted-foreground text-xs">
          {t("posts.connect.tiktokInboxHint")}
        </p>
      ) : null}
      {isEmpty && onRetryConnections ? (
        <div className="pt-2">
          <ConnectLoadError onRetry={onRetryConnections} />
        </div>
      ) : null}
      {isEmpty && !onRetryConnections ? (
        <p className="pt-2 text-muted-foreground text-sm">
          {t("posts.connect.noneConnected", { network: label })}
        </p>
      ) : null}
      {isEmpty ? null : (
        <ul className="divide-y">
          {isInboxProvider(provider)
            ? group.destinations.map((destination) => (
                <ConnectPageRow
                  canManage={canManage}
                  destination={destination}
                  key={destination.id}
                  provider={provider}
                  readOnly={readOnly}
                  workspaceId={workspaceId}
                />
              ))
            : null}
          {group.connections.map((inbox) => (
            <ConnectInboxRow
              canReconnect={canConnect}
              inbox={inbox}
              key={inbox.id}
              provider={provider}
              workspaceId={workspaceId}
            />
          ))}
        </ul>
      )}
      {group.truncated ? (
        <p className="pt-2 text-muted-foreground text-xs">
          {t("posts.connect.truncated", { count: group.destinations.length })}
        </p>
      ) : null}
    </section>
  )
}

export const ConnectLoadError = ({ onRetry }: { onRetry: () => void }) => {
  const t = useTranslations()
  return (
    <div
      className="flex items-center justify-center gap-2 rounded-2xl border bg-card p-6 text-destructive text-sm"
      role="alert"
    >
      {t("messages.errorLoadingData")}
      <Button onClick={onRetry} size="sm" variant="ghost">
        {t("actions.retry")}
      </Button>
    </div>
  )
}
