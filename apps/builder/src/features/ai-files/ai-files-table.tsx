"use client"

import { DataTable } from "@chatbotx.io/ui/components/data-table/data-table"
import { DataTableColumnHeader } from "@chatbotx.io/ui/components/data-table/data-table-column-header"
import { DataTableToolbar } from "@chatbotx.io/ui/components/data-table/data-table-toolbar"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useDataTable } from "@chatbotx.io/ui/hooks/use-data-table"
import type { ColumnDef } from "@tanstack/react-table"
import { format } from "date-fns"
import {
  DownloadIcon,
  EyeIcon,
  InfoIcon,
  MoreHorizontalIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import prettyBytes from "pretty-bytes"
import { use, useMemo, useState } from "react"
import { LockBadge } from "@/features/templates/components/lock-badge"
import {
  TemplateLockedList,
  useIsUndeletable,
} from "@/features/templates/components/lock-context"
import { useWorkspaceId } from "@/hooks/routing"
import { AIFileProcessingStatus } from "./ai-file-processing-status"
import { AIFilesCreate } from "./ai-files-create"
import { EmbeddingModelChangedText } from "./components/embedding-model-changed-text"
import { DeleteAIFileDialog } from "./delete-ai-file-dialog"
import type { listAIFiles } from "./queries"
import type { AIFileWithProcessing } from "./schema"

type AIFilesTableProps = {
  promises: Promise<[Awaited<ReturnType<typeof listAIFiles>>]>
}

function RowActionCell({
  aiFile,
  workspaceId,
}: {
  aiFile: AIFileWithProcessing
  workspaceId: string
}) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const router = useRouter()
  const undeletable = useIsUndeletable(aiFile.id)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon" variant="ghost">
              <MoreHorizontalIcon className="h-4 w-4" />
              <span className="sr-only">{t("actions.openMenu")}</span>
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            render={
              <Link href={`/space/${workspaceId}/ai-files/${aiFile.id}`}>
                <InfoIcon className="me-2 h-4 w-4" />
                {t("aiFiles.detail.details")}
              </Link>
            }
          />
          <DropdownMenuItem
            render={
              <Link href={aiFile.url} rel="noopener" target="_blank">
                <EyeIcon className="me-2 h-4 w-4" />
                {t("actions.view")}
              </Link>
            }
          />
          <DropdownMenuItem
            render={
              <Link href={aiFile.url} rel="noopener" target="_blank">
                <DownloadIcon className="me-2 h-4 w-4" />
                {t("actions.download")}
              </Link>
            }
          />
          <DropdownMenuItem
            className="text-destructive"
            disabled={undeletable}
            onClick={() => setOpen(true)}
          >
            <Trash2Icon className="me-2 h-4 w-4" />
            {t("actions.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DeleteAIFileDialog
        aiFile={aiFile}
        onSuccess={() => {
          router.refresh()
        }}
        open={open}
        setOpen={setOpen}
        showTrigger={false}
      />
    </>
  )
}

export default function AIFilesTable({ promises }: AIFilesTableProps) {
  const [{ data, embeddingTarget }] = use(promises)

  const router = useRouter()
  const t = useTranslations()
  const workspaceId = useWorkspaceId()

  const columns = useMemo<ColumnDef<AIFileWithProcessing>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.name.label")}
          />
        ),
        cell: ({ row }) => (
          <Tooltip>
            <TooltipTrigger
              render={
                <div className="flex max-w-[300px] items-center">
                  <Link
                    className="truncate"
                    href={`/space/${workspaceId}/ai-files/${row.original.id}`}
                  >
                    {row.original.name}
                  </Link>
                  <LockBadge resourceId={row.original.id} />
                </div>
              }
            />
            <TooltipContent>
              <p>{row.original.name}</p>
            </TooltipContent>
          </Tooltip>
        ),
        enableSorting: true,
        enableHiding: false,
      },
      {
        id: "fileType",
        accessorKey: "fileType",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.type.label")}
          />
        ),
        cell: ({ row }) => (
          <Tooltip>
            <TooltipTrigger
              render={
                <Badge
                  className="block max-w-[120px] truncate"
                  variant="secondary"
                >
                  {row.original.mimeType}
                </Badge>
              }
            />
            <TooltipContent>
              <p>{row.original.mimeType}</p>
            </TooltipContent>
          </Tooltip>
        ),
        enableSorting: true,
        enableHiding: true,
      },
      {
        id: "size",
        accessorKey: "size",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.size.label")}
          />
        ),
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {prettyBytes(row.original.size)}
          </span>
        ),
        enableSorting: true,
        enableHiding: true,
      },
      {
        id: "processingStatus",
        accessorKey: "processingStatus",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.processingStatus.label")}
          />
        ),
        cell: ({ row }) => (
          <div className="flex flex-wrap items-center gap-1">
            <AIFileProcessingStatus
              aiFileId={row.original.id}
              chunksCount={row.original.chunksCount}
              processingStatus={row.original.processingStatus}
            />
            {row.original.processingRun?.status === "error" ? (
              <Badge variant="destructive">
                {t("aiFiles.processingRun.failedBadge")}
              </Badge>
            ) : null}
            {row.original.embeddingOutdated ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Badge variant="outline">
                      {t("aiFiles.testQuery.needsReindex")}
                    </Badge>
                  }
                />
                <TooltipContent className="max-w-xs">
                  <EmbeddingModelChangedText file={row.original} />
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        ),
        enableSorting: false,
        enableHiding: true,
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t("fields.createdAt.label")}
          />
        ),
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {format(row.original.createdAt, "MMM dd, yyyy")}
          </span>
        ),
        enableSorting: true,
        enableHiding: true,
      },
      {
        id: "actions",
        header: t("actions.actions"),
        cell: ({ row }) => (
          <RowActionCell aiFile={row.original} workspaceId={workspaceId} />
        ),
        size: 50,
        enableSorting: false,
        enableHiding: false,
      },
    ],
    [t, workspaceId],
  )

  const { table } = useDataTable({
    data,
    columns,
    pageCount: 1,
    initialState: {
      sorting: [{ id: "createdAt", desc: true }],
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow) => originalRow.id,
    shallow: false,
    clearOnDefault: true,
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-bold text-xl">
          {t("aiFiles.title")}
        </CardTitle>
        <CardDescription>{t("aiFiles.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {embeddingTarget === null ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-800 text-sm dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
            {t("aiFiles.noEmbeddingProvider")}
          </p>
        ) : null}
        <TemplateLockedList
          resourceKind="aiFile"
          rows={data}
          workspaceId={workspaceId}
        >
          <DataTable table={table}>
            <DataTableToolbar table={table}>
              <AIFilesCreate
                onSuccess={() => {
                  router.refresh()
                }}
              />
              <Button
                nativeButton={false}
                render={
                  <Link href={`/space/${workspaceId}/ai-files/test-query`} />
                }
                size="sm"
                variant="outline"
              >
                {t("aiFiles.testQuery.open")}
              </Button>
            </DataTableToolbar>
          </DataTable>
        </TemplateLockedList>
      </CardContent>
    </Card>
  )
}
