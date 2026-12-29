"use client"

import { isSameContentSetName } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQuery } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { ContentSetEditor } from "./content-set-editor"
import { compatibleCopies, setNamed } from "./lib/content-sets"
import type {
  MessengerTemplateContentSetsGroupResponse,
  MessengerTemplateContentSetsOverviewRowResource,
} from "./schema/query"

type ContentSetRow = MessengerTemplateContentSetsOverviewRowResource

type ContentSetsEditorProps = {
  integrationMessenger: { id: string; workspaceId: string }
  row: ContentSetRow
  onClose: () => void
}

/**
 * Which set the editor shows: the set called `name`, or a new one being written
 * when `name` is null (`run` tells successive new sets apart, so each starts
 * blank).
 */
type ActiveSet = { name: string | null; run: number }

const firstActiveSet = (
  group: MessengerTemplateContentSetsGroupResponse,
  anchorId: string,
): ActiveSet => {
  const anchor = compatibleCopies(group.copies, anchorId)[0]
  const ownDefault = anchor?.contentSets.find((set) => set.isDefault)
  const name = ownDefault?.name ?? group.sets[0]?.name
  return { name: name ?? null, run: 0 }
}

function ContentSetsEditorBody({
  group,
  row,
  workspaceId,
  onDirtyChange,
  onRequestClose,
}: {
  group: MessengerTemplateContentSetsGroupResponse
  row: ContentSetRow
  workspaceId: string
  onDirtyChange: (dirty: boolean) => void
  /** Closes the sheet, after the discard confirmation when there are unsaved edits. */
  onRequestClose: () => void
}) {
  const t = useTranslations()
  const [active, setActive] = useState<ActiveSet>(() =>
    firstActiveSet(group, row.templateId),
  )
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState<ActiveSet | null>(null)
  // The name being typed for the set on screen, shown in the list at once.
  const [typedName, setTypedName] = useState("")
  const usable = compatibleCopies(group.copies, row.templateId)
  const anchor = usable.find((copy) => copy.templateId === row.templateId)

  const updateDirty = useCallback(
    (next: boolean) => {
      setDirty(next)
      onDirtyChange(next)
    },
    [onDirtyChange],
  )
  const switchTo = (next: ActiveSet) => {
    if (dirty) {
      setPending(next)
      return
    }
    setActive(next)
  }
  const onChanged = useCallback(
    (savedName: string | null) => {
      updateDirty(false)
      setActive((current) => ({ name: savedName, run: current.run + 1 }))
    },
    [updateDirty],
  )

  const activeKey = `${active.name ?? "new"}:${active.run}`

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label={t("messenger.messageTemplate.contentSets.setsLabel")}
        className="flex shrink-0 flex-col gap-2 border-b p-3 md:w-64 md:border-e md:border-b-0"
      >
        <h3 className="font-semibold text-sm">
          {t("messenger.messageTemplate.contentSets.setsTitle")}
        </h3>
        <ul className="flex gap-2 overflow-x-auto md:flex-col">
          {group.sets.map((set) => {
            const isCurrent =
              active.name !== null &&
              isSameContentSetName(active.name, set.name)
            const isDefaultHere = Boolean(
              anchor && setNamed(anchor, set.name)?.isDefault,
            )
            return (
              <li key={set.name}>
                <button
                  aria-current={isCurrent ? "true" : undefined}
                  className={cn(
                    "w-full min-w-40 rounded-md border p-2 text-start text-sm",
                    isCurrent && "border-primary bg-primary/5",
                  )}
                  onClick={() =>
                    switchTo({ name: set.name, run: active.run + 1 })
                  }
                  type="button"
                >
                  <span className="flex items-center gap-2 font-medium">
                    {set.name}
                    {isDefaultHere && (
                      <Badge variant="secondary">
                        {t(
                          "messenger.messageTemplate.contentSets.defaultBadge",
                        )}
                      </Badge>
                    )}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {t("messenger.messageTemplate.contentSets.setCoverage", {
                      pages: set.pageCount,
                      total: usable.length,
                    })}
                  </span>
                </button>
              </li>
            )
          })}
          {active.name === null && (
            <li>
              <span className="block w-full min-w-40 rounded-md border border-primary border-dashed bg-primary/5 p-2 text-sm">
                {typedName || t("messenger.messageTemplate.contentSets.newSet")}
              </span>
            </li>
          )}
        </ul>
        <Button
          disabled={active.name === null}
          onClick={() => switchTo({ name: null, run: active.run + 1 })}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlusIcon />
          {t("messenger.messageTemplate.contentSets.addSet")}
        </Button>
        <p className="text-muted-foreground text-xs">
          {t("messenger.messageTemplate.contentSets.setsHint")}
        </p>
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ContentSetEditor
          group={group}
          key={activeKey}
          onChanged={onChanged}
          onClose={onRequestClose}
          onDirtyChange={updateDirty}
          onNameChange={setTypedName}
          row={row}
          setName={active.name}
          workspaceId={workspaceId}
        />
      </div>

      <AlertDialog
        onOpenChange={(open) => !open && setPending(null)}
        open={pending !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("messenger.messageTemplate.contentSets.discard.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("messenger.messageTemplate.contentSets.discard.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("messenger.messageTemplate.contentSets.discard.keep")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending) {
                  updateDirty(false)
                  setActive(pending)
                }
                setPending(null)
              }}
            >
              {t("messenger.messageTemplate.contentSets.discard.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** The editor sheet: reads the template's group, then edits its named sets for one Page or several. */
export function ContentSetsEditor({
  integrationMessenger,
  row,
  onClose,
}: ContentSetsEditorProps) {
  const t = useTranslations()
  const [dirty, setDirty] = useState(false)
  const [confirmingClose, setConfirmingClose] = useState(false)
  // Esc, the X, an outside click and Cancel all end up here.
  const requestClose = () => {
    if (dirty) {
      setConfirmingClose(true)
      return
    }
    onClose()
  }
  const group = useQuery(
    orpc.messengerMessageTemplateAPIs.getMessengerTemplateContentSetsGroupInternalAPI.queryOptions(
      {
        input: {
          workspaceId: integrationMessenger.workspaceId,
          id: row.templateId,
        },
      },
    ),
  )

  return (
    <Sheet onOpenChange={(open) => !open && requestClose()} open>
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-6xl">
        <SheetHeader className="border-b">
          <p className="text-muted-foreground text-xs">
            {t("messenger.messageTemplate.contentSets.kicker", {
              language: row.language,
              count: row.parameters.length,
              pages: row.pageCount,
            })}
          </p>
          <SheetTitle className="break-all text-lg">{row.name}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("messenger.messageTemplate.contentSets.description")}
          </SheetDescription>
        </SheetHeader>

        {group.isPending && (
          <div
            className="flex flex-1 flex-col gap-3 p-4"
            data-testid="content-sets-editor-skeleton"
          >
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}

        {group.isError && (
          <div
            className="flex flex-1 flex-col items-start gap-3 p-4"
            role="alert"
          >
            <p className="text-sm">
              {t("messenger.messageTemplate.contentSets.loadError")}
            </p>
            <Button onClick={() => group.refetch()} size="sm" variant="outline">
              {t("messenger.messageTemplate.contentSets.retry")}
            </Button>
            <Button disabled type="button">
              {t("actions.save")}
            </Button>
          </div>
        )}

        {group.data && (
          <ContentSetsEditorBody
            group={group.data}
            onDirtyChange={setDirty}
            onRequestClose={requestClose}
            row={row}
            workspaceId={integrationMessenger.workspaceId}
          />
        )}
      </SheetContent>

      <AlertDialog onOpenChange={setConfirmingClose} open={confirmingClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("messenger.messageTemplate.contentSets.discard.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("messenger.messageTemplate.contentSets.discard.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("messenger.messageTemplate.contentSets.discard.keep")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>
              {t("messenger.messageTemplate.contentSets.discard.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  )
}
