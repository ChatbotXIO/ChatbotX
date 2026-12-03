"use client"

import { BUDGET_WINDOW_DAYS } from "@chatbotx.io/business/meta-business-agent/constants"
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
import { PlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import {
  getErrorCode,
  type KnownErrorCode,
  useMetaBusinessAgentErrorMessage,
} from "../lib/error-message"
import {
  type LimitRow,
  newRow,
  rowIssue,
  rowsFromBudgets,
  rowsSignature,
  toBudgetInputs,
} from "../lib/usage-limit-rows"
import { OptionalBadge } from "./optional-badge"
import { UNIT_LABEL_KEYS, UsageLimitRow } from "./usage-limit-row"

type UsageLimitsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
}

const BUDGET_CHANGED_CODE: KnownErrorCode = "metaBusinessAgentBudgetChanged"

/** AI usage limits for the whole business portfolio: saved together, with the version they were read at. */
export function UsageLimitsDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
}: UsageLimitsDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [edits, setEdits] = useState<LimitRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isChangedElsewhere, setIsChangedElsewhere] = useState(false)
  const [changedWhileSaving, setChangedWhileSaving] = useState(false)
  const nextKey = useRef(0)

  const budget = useQuery(
    orpc.metaBusinessAgentAPIs.getBudget.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
    }),
  )
  const update = useMutation({
    ...orpc.metaBusinessAgentAPIs.updateBudget.mutationOptions(),
    onSuccess: async (saved) => {
      await invalidate("budget")
      setEdits(null)
      if (saved.savedAsSent) {
        toast.success(t("messages.savedSuccessfully"))
        onOpenChange(false)
      } else {
        // Edited elsewhere meanwhile: keep the dialog open on the rows read back.
        setChangedWhileSaving(true)
      }
    },
    onError: async (failure) => {
      if (getErrorCode(failure) === BUDGET_CHANGED_CODE) {
        setIsChangedElsewhere(true)
        return
      }
      setError(errorMessage(failure))
      // The write may have reached Meta even though the call failed.
      await invalidate("budget")
    },
  })

  const data = budget.data
  const available = data?.state === "available" ? data : null
  const savedRows = available ? rowsFromBudgets(available.budgets) : []
  const rows = edits ?? savedRows
  const issues = rows.map((row, index) => rowIssue(row, rows.slice(0, index)))
  const isDirty =
    edits !== null && rowsSignature(edits) !== rowsSignature(savedRows)
  const canSave =
    isDirty &&
    issues.every((issue) => issue === null) &&
    !isChangedElsewhere &&
    !update.isPending

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setEdits(null)
      setError(null)
      setIsChangedElsewhere(false)
      setChangedWhileSaving(false)
    }
    onOpenChange(next)
  }
  const change = (next: LimitRow[]) => {
    setEdits(next)
    setError(null)
    setChangedWhileSaving(false)
  }
  const addRow = () => {
    nextKey.current += 1
    change([...rows, newRow(`new-${nextKey.current}`)])
  }
  const reload = () => {
    setEdits(null)
    setError(null)
    setIsChangedElsewhere(false)
    invalidate("budget")
  }
  const save = () => {
    if (!available) {
      return
    }
    setError(null)
    update.mutate({
      workspaceId,
      inboxId,
      expectedVersion: available.version,
      budgets: toBudgetInputs(rows),
    })
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {t("metaBusinessAgent.usageLimits.title")}
            <OptionalBadge />
          </DialogTitle>
          <DialogDescription>
            {t("metaBusinessAgent.usageLimits.description")}
          </DialogDescription>
        </DialogHeader>
        {budget.isPending ? <Skeleton className="h-48 w-full" /> : null}
        {budget.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(budget.error)}
          </p>
        ) : null}
        {data?.state === "unavailable" ? (
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.usageLimits.portfolioUnknown")}
          </p>
        ) : null}
        {available ? (
          <>
            <p className="text-sm">
              {available.portfolioName
                ? t("metaBusinessAgent.usageLimits.portfolioNote", {
                    name: available.portfolioName,
                  })
                : t("metaBusinessAgent.usageLimits.portfolioNoteUnnamed")}{" "}
              {t("metaBusinessAgent.usageLimits.limitReached")}
            </p>
            {rows.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("metaBusinessAgent.usageLimits.noLimit")}
              </p>
            ) : null}
            {canManage ? (
              <ul className="space-y-2">
                {rows.map((row, index) => (
                  <UsageLimitRow
                    disabled={update.isPending}
                    index={index}
                    issue={issues[index] ?? null}
                    key={row.key}
                    onChange={(patch) =>
                      change(
                        rows.map((current) =>
                          current.key === row.key
                            ? { ...current, ...patch }
                            : current,
                        ),
                      )
                    }
                    onRemove={() =>
                      change(rows.filter((current) => current.key !== row.key))
                    }
                    row={row}
                  />
                ))}
              </ul>
            ) : (
              <ul className="space-y-1">
                {rows.map((row) => (
                  <ReadOnlyLimit key={row.key} row={row} />
                ))}
              </ul>
            )}
            {canManage ? (
              <Button
                className="self-start"
                disabled={update.isPending}
                onClick={addRow}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon />
                {t("metaBusinessAgent.usageLimits.add")}
              </Button>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t("metaBusinessAgent.adminOnly")}
              </p>
            )}
          </>
        ) : null}
        {isChangedElsewhere ? (
          <div className="flex items-center justify-between gap-2" role="alert">
            <p className="text-destructive text-sm">
              {t("metaBusinessAgent.usageLimits.changedElsewhere")}
            </p>
            <Button onClick={reload} size="sm" type="button" variant="outline">
              {t("metaBusinessAgent.usageLimits.reload")}
            </Button>
          </div>
        ) : null}
        {changedWhileSaving ? (
          <p
            className="text-amber-700 text-sm dark:text-amber-400"
            role="alert"
          >
            {t("metaBusinessAgent.usageLimits.changedWhileSaving")}
          </p>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {canManage ? t("actions.cancel") : t("metaBusinessAgent.done")}
          </Button>
          {canManage && available ? (
            <Button disabled={!canSave} onClick={save} type="button">
              {t("metaBusinessAgent.usageLimits.save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type ReadOnlyLimitProps = { row: LimitRow }

function ReadOnlyLimit({ row }: ReadOnlyLimitProps) {
  const t = useTranslations()
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-sm">
      <span>{t(UNIT_LABEL_KEYS[row.unit])}</span>
      <span className="text-muted-foreground text-xs">
        {t("metaBusinessAgent.usageLimits.summary", {
          limit: Number(row.limit),
          days: BUDGET_WINDOW_DAYS[row.window],
        })}
        {row.startDate && row.endDate
          ? ` · ${row.startDate} – ${row.endDate}`
          : ""}
      </span>
    </li>
  )
}
