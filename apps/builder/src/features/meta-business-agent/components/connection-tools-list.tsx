"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import type { ConnectorResource, ToolResource } from "../lib/connection-types"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { ToolEditorDialog } from "./tool-editor-dialog"

type ToolEditorTarget = { toolId: string | null }

type ConnectionToolsListProps = {
  open: boolean
  workspaceId: string
  inboxId: string
  connector: ConnectorResource
}

/**
 * The actions of one saved connection. An HTTP connection's actions are
 * edited here; an MCP server's are discovered by Meta and listed read-only.
 */
export function ConnectionToolsList({
  open,
  workspaceId,
  inboxId,
  connector,
}: ConnectionToolsListProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [editor, setEditor] = useState<ToolEditorTarget | null>(null)
  const [removing, setRemoving] = useState<ToolResource | null>(null)
  const isEditable = connector.protocol === "http"

  const tools = useQuery(
    orpc.metaBusinessAgentAPIs.listTools.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId, connectorId: connector.id },
    }),
  )
  const remove = useMutation(
    orpc.metaBusinessAgentAPIs.removeTool.mutationOptions({
      onSuccess: async () => {
        await invalidate("connections")
        toast.success(t("messages.savedSuccessfully"))
        setRemoving(null)
      },
      onError: async (error) => {
        toast.error(errorMessage(error))
        setRemoving(null)
        await invalidate("connections")
      },
    }),
  )

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-sm">
          {t("metaBusinessAgent.connectionEditor.tools.title")}
        </h3>
        {isEditable ? (
          <Button
            onClick={() => setEditor({ toolId: null })}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon />
            {t("metaBusinessAgent.connectionEditor.tools.add")}
          </Button>
        ) : null}
      </div>
      {tools.isPending ? <Skeleton className="h-10 w-full" /> : null}
      {tools.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {errorMessage(tools.error)}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {tools.data?.tools.map((tool) => (
          <li
            className="flex items-center gap-2 rounded-md border px-2 py-1.5"
            key={tool.id}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-sm">{tool.name}</p>
              <p className="truncate text-muted-foreground text-xs">
                {tool.description}
              </p>
            </div>
            {isEditable ? (
              <>
                <Button
                  aria-label={t(
                    "metaBusinessAgent.connectionEditor.tools.edit",
                    {
                      name: tool.name,
                    },
                  )}
                  onClick={() => setEditor({ toolId: tool.id })}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <PencilIcon />
                </Button>
                <Button
                  aria-label={t(
                    "metaBusinessAgent.connectionEditor.tools.remove",
                    {
                      name: tool.name,
                    },
                  )}
                  onClick={() => setRemoving(tool)}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon />
                </Button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {editor ? (
        <ToolEditorDialog
          connectorId={connector.id}
          connectorName={connector.name}
          inboxId={inboxId}
          onOpenChange={(next) => {
            if (!next) {
              setEditor(null)
            }
          }}
          open
          toolId={editor.toolId}
          workspaceId={workspaceId}
        />
      ) : null}
      <ConfirmDialog
        confirmLabel={t("actions.delete")}
        description={t(
          "metaBusinessAgent.connectionEditor.tools.removeDescription",
        )}
        destructive
        isPending={remove.isPending}
        onConfirm={() =>
          removing &&
          remove.mutate({
            workspaceId,
            inboxId,
            connectorId: connector.id,
            toolId: removing.id,
          })
        }
        onOpenChange={(next) => {
          if (!next) {
            setRemoving(null)
          }
        }}
        open={removing !== null}
        title={t("metaBusinessAgent.connectionEditor.tools.removeTitle", {
          name: removing?.name ?? "",
        })}
      />
    </section>
  )
}
