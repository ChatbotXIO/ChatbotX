"use client"

import { isSupportAccessEnabled } from "@chatbotx.io/business/workspace-member/predicates"
import { DataTable } from "@chatbotx.io/ui/components/data-table/data-table"
import { DataTableColumnHeader } from "@chatbotx.io/ui/components/data-table/data-table-column-header"
import { DataTableToolbar } from "@chatbotx.io/ui/components/data-table/data-table-toolbar"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useDataTable } from "@chatbotx.io/ui/hooks/use-data-table"
import { formatDate } from "@chatbotx.io/ui/lib/format"
import type { ColumnDef } from "@tanstack/react-table"
import { format } from "date-fns"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useLocale, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { use, useMemo } from "react"
import { CreateAdminWorkspaceDialog } from "@/enterprise/features/admin-workspaces/create-admin-workspace-dialog"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { cancelAdminWorkspaceDeletionAction } from "./actions/workspace-deletion.action"
import { DeleteAdminWorkspaceDialog } from "./delete-admin-workspace-dialog"
import type { ListAdminWorkspacesResponse } from "./queries"

type AdminWorkspacesTableProps = {
  canCreateWorkspace: boolean
  consentRequired: boolean
  promises: Promise<[ListAdminWorkspacesResponse]>
}

type AdminWorkspaceRow = ListAdminWorkspacesResponse["data"][number]

function activeSupportUntil(row: AdminWorkspaceRow): Date | null {
  const { supportAccessUntil } = row
  return supportAccessUntil && isSupportAccessEnabled({ supportAccessUntil })
    ? supportAccessUntil
    : null
}

function OwnerCell({ row }: { row: AdminWorkspaceRow }) {
  const t = useTranslations()

  return (
    <div className="flex flex-col">
      <span className="font-medium">
        {row.ownerName ?? t("platformAdmin.workspaces.notAvailable")}
      </span>
      <span className="text-muted-foreground text-xs">{row.ownerEmail}</span>
    </div>
  )
}

function NameCell({ row }: { row: AdminWorkspaceRow }) {
  const t = useTranslations()
  const locale = useLocale()

  if (!row.scheduledDeletionAt) {
    return row.name
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <span>{row.name}</span>
      {row.purgeStartedAt ? (
        <span className="text-destructive text-xs">
          {t("workspace.deletion.purging")}
        </span>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="destructive">{t("workspace.deletion.badge")}</Badge>
          <span className="text-muted-foreground text-xs">
            {formatDate(row.scheduledDeletionAt, {
              hour: "numeric",
              minute: "numeric",
              locale,
            })}
          </span>
        </div>
      )}
    </div>
  )
}

function UndoDeletionButton({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const router = useRouter()
  const { execute, isPending } = useAction(
    cancelAdminWorkspaceDeletionAction.bind(null, workspaceId),
    {
      onSuccess: () => router.refresh(),
      onError: (result) => {
        toastActionError(t("platformAdmin.workspaces.deletionRequestFailed"))(
          result,
        )
        router.refresh()
      },
    },
  )

  return (
    <Button
      disabled={isPending}
      onClick={() => execute()}
      size="sm"
      type="button"
      variant="outline"
    >
      {isPending && <Loader2Icon className="animate-spin" />}
      {t("actions.undo")}
    </Button>
  )
}

function DeletionControl({ row }: { row: AdminWorkspaceRow }) {
  if (row.purgeStartedAt) {
    return null
  }
  return row.scheduledDeletionAt ? (
    <UndoDeletionButton workspaceId={row.id} />
  ) : (
    <DeleteAdminWorkspaceDialog workspace={row} />
  )
}

export function AdminWorkspacesTable({
  canCreateWorkspace,
  consentRequired,
  promises,
}: AdminWorkspacesTableProps) {
  const [{ data, pageCount }] = use(promises)
  const t = useTranslations()

  const columns = useMemo<ColumnDef<AdminWorkspaceRow>[]>(
    () => [
      {
        id: "name",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.name.label")}
          />
        ),
        cell: ({ row }) => <NameCell row={row.original} />,
        meta: {
          label: t("fields.name.label"),
          placeholder: t("platformAdmin.workspaces.searchPlaceholder"),
          variant: "text",
          filterKey: "keyword",
        },
        enableColumnFilter: true,
        enableSorting: false,
        enableHiding: false,
      },
      {
        id: "owner",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("platformAdmin.workspaces.owner")}
          />
        ),
        cell: ({ row }) => <OwnerCell row={row.original} />,
        enableSorting: false,
        enableHiding: false,
      },
      {
        id: "tenant",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("platformAdmin.workspaces.tenant")}
          />
        ),
        cell: ({ row }) =>
          row.original.tenantName ?? t("platformAdmin.workspaces.notAvailable"),
        enableSorting: false,
      },
      {
        id: "createdAt",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.createdAt.label")}
          />
        ),
        cell: ({ row }) => format(row.original.createdAt, "PP"),
        enableSorting: false,
      },
      {
        id: "supportStatus",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("platformAdmin.workspaces.supportStatus")}
          />
        ),
        cell: ({ row }) => {
          if (!consentRequired) {
            return (
              <Badge variant="secondary">
                {t("platformAdmin.workspaces.supportAccessible")}
              </Badge>
            )
          }

          const activeUntil = activeSupportUntil(row.original)
          if (activeUntil) {
            return (
              <Badge variant="secondary">
                {t("platformAdmin.workspaces.supportEnabledUntil", {
                  time: format(activeUntil, "PPp"),
                })}
              </Badge>
            )
          }

          return (
            <span className="text-muted-foreground">
              {t("platformAdmin.workspaces.supportOff")}
            </span>
          )
        },
        enableSorting: false,
      },
      {
        id: "actions",
        cell: ({ row }) => {
          const canOpenAsSupport =
            !consentRequired || activeSupportUntil(row.original) !== null

          return (
            <div className="flex items-center justify-end gap-2">
              {canOpenAsSupport && (
                <Button
                  nativeButton={false}
                  render={<Link href={`/space/${row.original.id}`} />}
                  size="sm"
                  variant="outline"
                >
                  {t("platformAdmin.workspaces.openAsSupport")}
                </Button>
              )}
              <DeletionControl row={row.original} />
            </div>
          )
        },
        enableHiding: false,
      },
    ],
    [consentRequired, t],
  )

  const { table } = useDataTable({
    data,
    columns,
    pageCount,
    initialState: {
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow) => originalRow.id,
    shallow: false,
    clearOnDefault: true,
  })

  return (
    <DataTable table={table}>
      <DataTableToolbar table={table}>
        {canCreateWorkspace && <CreateAdminWorkspaceDialog />}
      </DataTableToolbar>
    </DataTable>
  )
}
