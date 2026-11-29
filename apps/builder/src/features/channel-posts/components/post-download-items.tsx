"use client"

import { DropdownMenuItem } from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { DownloadIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { PostsExportKind } from "../lib/posts-list-input"

type DownloadItem = {
  kind: PostsExportKind
  labelKey:
    | "posts.actions.downloadComments"
    | "posts.actions.downloadEmails"
    | "posts.actions.downloadPhones"
  /** Lists contact data: shown only to a member who may see phone numbers and emails. */
  requiresContactData: boolean
}

const DOWNLOAD_ITEMS: readonly DownloadItem[] = [
  {
    kind: "comments",
    labelKey: "posts.actions.downloadComments",
    requiresContactData: false,
  },
  {
    kind: "phones",
    labelKey: "posts.actions.downloadPhones",
    requiresContactData: true,
  },
  {
    kind: "emails",
    labelKey: "posts.actions.downloadEmails",
    requiresContactData: true,
  },
]

/**
 * The download items of a post's menu (row and detail panel): comments, phone
 * numbers and emails. Each opens the download dialog (kept by the page, since
 * a menu unmounts its content when it closes), where the source, columns and
 * filters are chosen.
 */
export const PostDownloadItems = ({
  canViewContactData,
  onOpenDownload,
  readOnly,
}: {
  canViewContactData: boolean
  onOpenDownload: (kind: PostsExportKind) => void
  readOnly: boolean
}) => {
  const t = useTranslations()
  // A download spends a message, so an expired workspace is refused by the server.
  const title = readOnly ? t("posts.export.blocked") : undefined

  return DOWNLOAD_ITEMS.filter(
    (item) => canViewContactData || !item.requiresContactData,
  ).map((item) => (
    <DropdownMenuItem
      disabled={readOnly}
      key={item.kind}
      onClick={() => onOpenDownload(item.kind)}
      title={title}
    >
      <DownloadIcon />
      {t(item.labelKey)}
    </DropdownMenuItem>
  ))
}
