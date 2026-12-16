"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"

/** The small icon-only button of the actions column, and its icon. */
export const ACTION_BUTTON_CLASS = "size-7"
export const ACTION_ICON_CLASS = "size-3.5"

type ComposedPostActionHandlers = {
  busy: boolean
  canDelete: boolean
  canRetry: boolean
  duplicating: boolean
  onDelete: () => void
  onDuplicate: () => void
  onRetry: () => void
  /** The plan has ended: deleting stays open (it only takes work away), the rest is locked. */
  readOnly: boolean
}

/** A phone card's menu: the same duplicate, retry and delete as the icon buttons, in one `⋯` menu. */
export const ComposedPostMenu = ({
  busy,
  canDelete,
  canRetry,
  duplicating,
  onDelete,
  onDuplicate,
  onRetry,
  readOnly,
}: ComposedPostActionHandlers) => {
  const t = useTranslations()
  const disabled = busy || readOnly
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("posts.moreActions")}
            size="icon-sm"
            title={t("posts.moreActions")}
            variant="ghost"
          >
            {duplicating ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <EllipsisIcon />
            )}
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={disabled} onClick={onDuplicate}>
          <CopyIcon />
          {t("actions.duplicate")}
        </DropdownMenuItem>
        {canRetry ? (
          <DropdownMenuItem disabled={disabled} onClick={onRetry}>
            <RefreshCwIcon />
            {t("actions.retry")}
          </DropdownMenuItem>
        ) : null}
        {canDelete ? (
          <DropdownMenuItem disabled={busy} onClick={onDelete}>
            <Trash2Icon />
            {t("actions.delete")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Up to four icon buttons: open (edit, or look once it is out), duplicate, retry and delete. */
export const ComposedPostActions = ({
  busy,
  canDelete,
  canEdit,
  canRetry,
  duplicating,
  editHref,
  onDelete,
  onDuplicate,
  onRetry,
  readOnly,
}: ComposedPostActionHandlers & {
  /** The post can still be changed; else the link only shows it. */
  canEdit: boolean
  editHref: string
}) => {
  const t = useTranslations()
  const openLabel = canEdit ? t("actions.edit") : t("actions.view")
  const OpenIcon = canEdit ? PencilIcon : EyeIcon
  const disabled = busy || readOnly

  return (
    <div className="flex items-center gap-1 md:border-s md:ps-4">
      <Link
        aria-label={openLabel}
        className={cn(
          buttonVariants({ size: "icon", variant: "ghost" }),
          ACTION_BUTTON_CLASS,
        )}
        href={editHref}
        title={openLabel}
      >
        <OpenIcon className={ACTION_ICON_CLASS} />
      </Link>
      <Button
        aria-label={t("actions.duplicate")}
        className={ACTION_BUTTON_CLASS}
        disabled={disabled}
        onClick={onDuplicate}
        size="icon"
        title={t("actions.duplicate")}
        variant="ghost"
      >
        {duplicating ? (
          <Loader2Icon className={cn("animate-spin", ACTION_ICON_CLASS)} />
        ) : (
          <CopyIcon className={ACTION_ICON_CLASS} />
        )}
      </Button>
      {canRetry ? (
        <Button
          aria-label={t("actions.retry")}
          className={ACTION_BUTTON_CLASS}
          disabled={disabled}
          onClick={onRetry}
          size="icon"
          title={t("actions.retry")}
          variant="ghost"
        >
          <RefreshCwIcon className={ACTION_ICON_CLASS} />
        </Button>
      ) : null}
      {canDelete ? (
        <Button
          aria-label={t("actions.delete")}
          className={ACTION_BUTTON_CLASS}
          disabled={busy}
          onClick={onDelete}
          size="icon"
          title={t("actions.delete")}
          variant="ghost"
        >
          <Trash2Icon className={ACTION_ICON_CLASS} />
        </Button>
      ) : null}
    </div>
  )
}
