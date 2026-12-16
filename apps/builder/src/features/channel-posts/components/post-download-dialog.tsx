"use client"

import type { ChannelPostExportColumn } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import {
  MultiSelect,
  type MultiSelectOption,
} from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { defaultLocale, isLocale } from "@chatbotx.io/utils/ui-locale"
import { DownloadIcon, Loader2Icon } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { useId, useMemo, useState } from "react"
import type { useChannelCommentExport } from "../hooks/use-channel-comment-export"
import { useDownloadPostsExport } from "../hooks/use-download-posts-export"
import { canReadCommentsFromChannel } from "../lib/channel-export"
import {
  availableExportColumns,
  buildExportOptions,
  defaultExportColumns,
  keepAvailableColumns,
  kindHasDedupe,
  mergePickedColumns,
  type PostExportSource,
} from "../lib/export-dialog-options"
import type { PostsExportKind } from "../lib/posts-list-input"
import {
  type PickedExportTag,
  PostDownloadTagPicker,
} from "./post-download-tag-picker"
import type { ManagedPost } from "./post-row"

const TITLE_KEYS = {
  comments: "posts.actions.downloadComments",
  emails: "posts.actions.downloadEmails",
  phones: "posts.actions.downloadPhones",
} as const satisfies Record<PostsExportKind, string>

const DEDUPE_HINT_KEYS = {
  emails: "posts.export.dialog.dedupeEmailsHint",
  phones: "posts.export.dialog.dedupePhonesHint",
} as const

type PostDownloadFormProps = {
  canViewContactData: boolean
  channelExport: ReturnType<typeof useChannelCommentExport>
  kind: PostsExportKind
  onClose: () => void
  post: ManagedPost
  readOnly: boolean
  workspaceId: string
}

const PostDownloadForm = ({
  canViewContactData,
  channelExport,
  kind,
  onClose,
  post,
  readOnly,
  workspaceId,
}: PostDownloadFormProps) => {
  const t = useTranslations()
  const rawLocale = useLocale()
  const locale = isLocale(rawLocale) ? rawLocale : defaultLocale
  const sourceId = useId()
  const dedupeId = useId()
  const storedExport = useDownloadPostsExport(workspaceId)
  const canReadFromChannel = canReadCommentsFromChannel(post.channel)

  const [source, setSource] = useState<PostExportSource>("stored")
  const [pickedColumns, setPickedColumns] = useState<ChannelPostExportColumn[]>(
    () => defaultExportColumns({ canViewContactData, kind, source: "stored" }),
  )
  const [dedupe, setDedupe] = useState(true)
  const [pickedTags, setPickedTags] = useState<PickedExportTag[]>([])
  const tagIds = pickedTags.map((tag) => tag.id)

  const scope = { canViewContactData, kind, source }
  // A column the source does not offer is left out, and comes back if the source does.
  const columns = keepAvailableColumns(pickedColumns, scope)
  const columnOptions: MultiSelectOption[] = useMemo(
    () =>
      availableExportColumns({ canViewContactData, kind, source }).map(
        (item) => ({
          label: t(`posts.export.columns.${item.column}`),
          value: item.column,
        }),
      ),
    [canViewContactData, kind, source, t],
  )

  const isPending =
    source === "stored" ? storedExport.isDownloading : channelExport.isBusy
  const canSubmit = columns.length > 0 && !isPending && !readOnly

  const submit = async (): Promise<void> => {
    const options = buildExportOptions({
      columns,
      dedupe,
      kind,
      locale,
      source,
      tagIds,
    })
    if (source === "channel") {
      channelExport.start(kind, [post.id], options)
      onClose()
      return
    }
    if (await storedExport.download(kind, [post.id], options)) {
      onClose()
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSubmit) {
          submit()
        }
      }}
    >
      {canReadFromChannel ? (
        <div className="space-y-2">
          <Label id={sourceId}>{t("posts.export.dialog.source")}</Label>
          <RadioGroup
            aria-labelledby={sourceId}
            className="flex flex-row flex-wrap gap-4"
            onValueChange={(next) =>
              setSource(next === "channel" ? "channel" : "stored")
            }
            value={source}
          >
            {(["stored", "channel"] as const).map((option) => (
              <div className="flex items-center gap-2" key={option}>
                <RadioGroupItem id={`${sourceId}-${option}`} value={option} />
                <Label
                  className="font-normal"
                  htmlFor={`${sourceId}-${option}`}
                >
                  {option === "stored"
                    ? t("posts.export.sourceStored")
                    : t("posts.export.sourceChannel")}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </div>
      ) : null}

      <div className="space-y-2">
        <Label>{t("posts.export.dialog.columns")}</Label>
        <MultiSelect
          defaultValue={columns}
          hideSelectAll
          key={`columns-${kind}-${source}`}
          maxCount={3}
          onValueChange={(next) =>
            setPickedColumns((previous) =>
              mergePickedColumns(
                previous,
                next.filter((value): value is ChannelPostExportColumn =>
                  columnOptions.some((option) => option.value === value),
                ),
                scope,
              ),
            )
          }
          options={columnOptions}
          placeholder={t("posts.export.dialog.columnsPlaceholder")}
        />
      </div>

      {kindHasDedupe(kind) ? (
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor={dedupeId}>{t("posts.export.dialog.dedupe")}</Label>
            <p className="text-muted-foreground text-xs">
              {t(DEDUPE_HINT_KEYS[kind])}
            </p>
          </div>
          <Switch checked={dedupe} id={dedupeId} onCheckedChange={setDedupe} />
        </div>
      ) : null}

      {source === "stored" ? (
        <PostDownloadTagPicker
          onChange={setPickedTags}
          picked={pickedTags}
          workspaceId={workspaceId}
        />
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button onClick={onClose} type="button" variant="outline">
          {t("actions.cancel")}
        </Button>
        <Button
          disabled={!canSubmit}
          title={readOnly ? t("posts.export.blocked") : undefined}
          type="submit"
        >
          {isPending ? (
            <Loader2Icon className="animate-spin" />
          ) : (
            <DownloadIcon />
          )}
          {t("posts.export.dialog.submit")}
        </Button>
      </div>
    </form>
  )
}

/**
 * Download of a post's comments, phone numbers or emails: where to read from,
 * which columns, whether to drop repeated values and which tags to keep, then
 * one "Download CSV" button. Stored data downloads at once; "Read from
 * channel" starts the background export the page already follows.
 */
export const PostDownloadDialog = ({
  canViewContactData,
  channelExport,
  kind,
  onOpenChange,
  open,
  post,
  readOnly,
  workspaceId,
}: Omit<PostDownloadFormProps, "onClose"> & {
  onOpenChange: (open: boolean) => void
  open: boolean
}) => {
  const t = useTranslations()
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(TITLE_KEYS[kind])}</DialogTitle>
          <DialogDescription>
            {t("posts.export.dialog.description")}
          </DialogDescription>
        </DialogHeader>
        <PostDownloadForm
          canViewContactData={canViewContactData}
          channelExport={channelExport}
          kind={kind}
          onClose={() => onOpenChange(false)}
          post={post}
          readOnly={readOnly}
          workspaceId={workspaceId}
        />
      </DialogContent>
    </Dialog>
  )
}
