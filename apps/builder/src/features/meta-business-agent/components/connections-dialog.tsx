"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import type {
  ConnectorAuthType,
  ConnectorList,
  ConnectorResource,
  ConnectorStatus,
} from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { formatConnectionDate } from "../lib/format-connection-date"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import { POLL_BOUNDS, useBoundedRefetchInterval } from "../lib/polling"
import { ConnectionEditorDialog } from "./connection-editor-dialog"
import { ConnectionErrorsSheet } from "./connection-errors-sheet"
import { OptionalBadge } from "./optional-badge"

const STATUS_PILLS = {
  active: {
    labelKey: "metaBusinessAgent.connections.status.active",
    className: SUCCESS_PILL_CLASS,
  },
  pendingOauth: {
    labelKey: "metaBusinessAgent.connections.status.pendingOauth",
    className: WARNING_PILL_CLASS,
  },
  expired: {
    labelKey: "metaBusinessAgent.connections.status.expired",
    className: WARNING_PILL_CLASS,
  },
  error: {
    labelKey: "metaBusinessAgent.connections.status.error",
    className: "border-0 bg-destructive/10 text-destructive",
  },
} as const satisfies Record<
  ConnectorStatus,
  { labelKey: string; className: string }
>

const AUTH_LABEL_KEYS = {
  none: "metaBusinessAgent.connections.auth.none",
  apiKey: "metaBusinessAgent.connections.auth.apiKey",
  oauthClientCredentials: "metaBusinessAgent.connections.auth.oauth",
  other: "metaBusinessAgent.connections.auth.other",
} as const satisfies Record<ConnectorAuthType, string>

type EditorTarget =
  | { kind: "create" }
  | { kind: "edit"; connectorId: string; startWithCredentials: boolean }
type LogsTarget = { id: string; name: string }

type ConnectionDetailProps = { connector: ConnectorResource }

/** The second line of a row: what it is, where it points and how it signs in. */
function ConnectionDetail({ connector }: ConnectionDetailProps) {
  const t = useTranslations()
  const { mcpSync } = connector
  if (connector.protocol === "http") {
    return (
      <>
        <span className="truncate">
          {t("metaBusinessAgent.connections.httpDetail", {
            url: connector.baseUrl,
            auth: t(AUTH_LABEL_KEYS[connector.auth.type]),
          })}
        </span>
        {connector.auth.oauthCredentials === "set" ? (
          <span>{t("metaBusinessAgent.connections.oauthSet")}</span>
        ) : null}
      </>
    )
  }
  if (!mcpSync) {
    return <span>{t("metaBusinessAgent.connections.mcpDetail")}</span>
  }
  if (mcpSync.sync === "pending") {
    return <span>{t("metaBusinessAgent.connections.mcpReading")}</span>
  }
  if (mcpSync.sync === "error") {
    return (
      <span className="text-amber-700 dark:text-amber-400">
        {mcpSync.toolCount === null
          ? t("metaBusinessAgent.connections.mcpRefreshFailed")
          : t("metaBusinessAgent.connections.mcpRefreshFailedKept", {
              count: mcpSync.toolCount,
            })}
      </span>
    )
  }
  return (
    <span>
      {t("metaBusinessAgent.connections.mcpReady", {
        count: mcpSync.toolCount ?? 0,
      })}
      {mcpSync.lastSuccessAt
        ? ` · ${t("metaBusinessAgent.connections.lastRefreshed", {
            when: formatConnectionDate(mcpSync.lastSuccessAt, true),
          })}`
        : null}
    </span>
  )
}

type ConnectionRowProps = {
  connector: ConnectorResource
  canManage: boolean
  isRefreshing: boolean
  onEdit: (startWithCredentials: boolean) => void
  onErrors: () => void
  onRefresh: () => void
}

function ConnectionRow({
  connector,
  canManage,
  isRefreshing,
  onEdit,
  onErrors,
  onRefresh,
}: ConnectionRowProps) {
  const t = useTranslations()

  if (connector.managedByChatbotx) {
    return (
      <li className="flex flex-col gap-1 rounded-md border px-2 py-1.5">
        <span className="flex items-center gap-2 font-medium text-sm">
          <span className="truncate">{connector.name}</span>
          <Badge variant="secondary">
            {t("metaBusinessAgent.connections.managed")}
          </Badge>
        </span>
        <span className="text-muted-foreground text-xs">
          {t("metaBusinessAgent.connections.managedHint")}
        </span>
      </li>
    )
  }

  const pill = STATUS_PILLS[connector.status]
  const isExpired = connector.status === "expired"
  return (
    <li className="flex items-center gap-2 rounded-md border px-2 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 font-medium text-sm">
          <span className="truncate">{connector.name}</span>
          <Badge className={pill.className} variant="outline">
            {t(pill.labelKey)}
          </Badge>
        </span>
        <span className="flex flex-wrap gap-x-2 text-muted-foreground text-xs">
          <ConnectionDetail connector={connector} />
        </span>
        {isExpired ? (
          <span className="text-amber-700 text-xs dark:text-amber-400">
            {t("metaBusinessAgent.connections.expiredHint")}
          </span>
        ) : null}
        {connector.status === "error" && connector.statusMessage ? (
          <span className="truncate text-destructive text-xs">
            {connector.statusMessage}
          </span>
        ) : null}
      </div>
      {canManage ? (
        <div className="flex shrink-0 gap-1.5">
          {isExpired ? (
            <Button onClick={() => onEdit(true)} size="sm" type="button">
              {t("metaBusinessAgent.connections.replaceKey")}
            </Button>
          ) : null}
          {connector.protocol === "mcp" ? (
            <Button
              disabled={isRefreshing}
              onClick={onRefresh}
              size="sm"
              type="button"
              variant="outline"
            >
              {isRefreshing ? <Loader2Icon className="animate-spin" /> : null}
              {t("metaBusinessAgent.connections.refresh")}
            </Button>
          ) : null}
          <Button
            onClick={() => onEdit(false)}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.edit")}
          </Button>
          <Button onClick={onErrors} size="sm" type="button" variant="outline">
            {t("metaBusinessAgent.connections.errors")}
          </Button>
        </div>
      ) : null}
    </li>
  )
}

type ConnectionsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
}

/** "Connect your own API": the connections the AI can call, their state, and the way into editing them. */
export function ConnectionsDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
}: ConnectionsDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  const [logs, setLogs] = useState<LogsTarget | null>(null)

  const polling = useBoundedRefetchInterval<ConnectorList>(
    POLL_BOUNDS.mcpSync,
    (data) =>
      data?.connectors.some(
        (connector) => connector.mcpSync?.sync === "pending",
      ) ?? false,
  )
  const connectors = useQuery(
    orpc.metaBusinessAgentAPIs.listConnectors.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
      refetchInterval: polling.refetchInterval,
    }),
  )
  const refresh = useMutation(
    orpc.metaBusinessAgentAPIs.refreshConnectorTools.mutationOptions({
      onSuccess: async (result) => {
        polling.restart()
        await invalidate("connections")
        if (result.sync === "error") {
          toast.error(t("metaBusinessAgent.connections.mcpRefreshFailed"))
        }
      },
      onError: async (error) => {
        toast.error(errorMessage(error))
        await invalidate("connections")
      },
    }),
  )

  const list = connectors.data?.connectors ?? []
  const hasPending = list.some((c) => c.mcpSync?.sync === "pending")
  const editing =
    editor?.kind === "edit"
      ? list.find((connector) => connector.id === editor.connectorId)
      : undefined
  const isEditorOpen =
    editor?.kind === "create" ||
    (editor?.kind === "edit" && editing !== undefined)

  return (
    <>
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader className="flex-row items-start justify-between gap-4 pr-8">
            <div className="flex flex-col gap-1">
              <DialogTitle className="flex items-center gap-2">
                {t("metaBusinessAgent.connections.title")}
                <OptionalBadge />
              </DialogTitle>
              <DialogDescription>
                {t("metaBusinessAgent.connections.description")}
              </DialogDescription>
            </div>
            {canManage ? (
              <Button
                onClick={() => setEditor({ kind: "create" })}
                size="sm"
                type="button"
              >
                {t("metaBusinessAgent.connections.new")}
              </Button>
            ) : null}
          </DialogHeader>
          {canManage ? null : (
            <p className="text-muted-foreground text-sm">
              {t("metaBusinessAgent.adminOnly")}
            </p>
          )}
          {connectors.isPending ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : null}
          {connectors.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(connectors.error)}
            </p>
          ) : null}
          <ul className="flex flex-col gap-2">
            {list.map((connector) => (
              <ConnectionRow
                canManage={canManage}
                connector={connector}
                isRefreshing={refresh.isPending}
                key={connector.id}
                onEdit={(startWithCredentials) =>
                  setEditor({
                    kind: "edit",
                    connectorId: connector.id,
                    startWithCredentials,
                  })
                }
                onErrors={() =>
                  setLogs({ id: connector.id, name: connector.name })
                }
                onRefresh={() =>
                  refresh.mutate({
                    workspaceId,
                    inboxId,
                    connectorId: connector.id,
                  })
                }
              />
            ))}
          </ul>
          {hasPending && polling.isExhausted() ? (
            <Button
              className="self-start"
              onClick={() => {
                polling.restart()
                connectors.refetch()
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("metaBusinessAgent.connections.checkAgain")}
            </Button>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {t("metaBusinessAgent.connections.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConnectionEditorDialog
        canManage={canManage}
        connector={editing ?? null}
        inboxId={inboxId}
        onOpenChange={(next) => {
          if (!next) {
            setEditor(null)
          }
        }}
        open={isEditorOpen}
        startWithCredentials={
          editor?.kind === "edit" && editor.startWithCredentials
        }
        workspaceId={workspaceId}
      />
      <ConnectionErrorsSheet
        canManage={canManage}
        connectorId={logs?.id ?? ""}
        connectorName={logs?.name ?? ""}
        inboxId={inboxId}
        onOpenChange={(next) => {
          if (!next) {
            setLogs(null)
          }
        }}
        open={logs !== null}
        workspaceId={workspaceId}
      />
    </>
  )
}
