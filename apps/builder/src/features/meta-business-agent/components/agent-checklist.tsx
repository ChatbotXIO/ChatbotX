"use client"

import { CHECKLIST_ITEM_DONE } from "@chatbotx.io/business/meta-business-agent/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { CheckCircle2Icon, CircleIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { AdminOnly } from "@/components/admin-only"
import type { AgentOverviewResource } from "../schema/agent"

type Checklist = NonNullable<AgentOverviewResource["checklist"]>

export type ChecklistRowId = keyof typeof CHECKLIST_ITEM_DONE

type AgentChecklistProps = {
  checklist: Checklist
  canManage: boolean
  onOpen: (row: ChecklistRowId) => void
  onDisconnectStore: () => void
}

/** The store connection is changing at Meta (a worker finishes the transition). */
export const isStoreBusy = (status: Checklist["storeConnection"]["status"]) =>
  status === "connecting" || status === "disconnecting"

const STORE_SUMMARY_KEYS = {
  connected: "metaBusinessAgent.checklist.storeConnection.connected",
  connecting: "metaBusinessAgent.checklist.storeConnection.connecting",
  disconnecting: "metaBusinessAgent.checklist.storeConnection.disconnecting",
  failed: "metaBusinessAgent.checklist.storeConnection.failed",
  notConnected: "metaBusinessAgent.checklist.storeConnection.notConnected",
} as const satisfies Record<Checklist["storeConnection"]["status"], string>

type RowProps = {
  isDone: boolean
  title: string
  summary: string
  children: ReactNode
}

const ChecklistRow = ({ isDone, title, summary, children }: RowProps) => (
  <div className="flex items-center gap-3 border-t py-3 first:border-t-0">
    {isDone ? (
      <CheckCircle2Icon
        aria-hidden
        className="size-5 shrink-0 text-emerald-700 dark:text-emerald-400"
      />
    ) : (
      <CircleIcon
        aria-hidden
        className="size-5 shrink-0 text-muted-foreground"
      />
    )}
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="font-medium text-sm">{title}</span>
      <span className="truncate text-muted-foreground text-xs">{summary}</span>
    </div>
    <div className="flex shrink-0 items-center gap-2">{children}</div>
  </div>
)

export function AgentChecklist({
  checklist,
  canManage,
  onOpen,
  onDisconnectStore,
}: AgentChecklistProps) {
  const t = useTranslations()
  const { businessInfo, faqs, instructions, storeConnection } = checklist
  const instructionTotal =
    instructions.active + instructions.inReview + instructions.blocked
  const storeStatus = storeConnection.status
  const isStoreConnected = CHECKLIST_ITEM_DONE.storeConnection(checklist)

  const instructionStatusParts = [
    instructions.active > 0
      ? t("metaBusinessAgent.checklist.instructions.active", {
          count: instructions.active,
        })
      : null,
    instructions.inReview > 0
      ? t("metaBusinessAgent.checklist.instructions.inReview", {
          count: instructions.inReview,
        })
      : null,
    instructions.blocked > 0
      ? t("metaBusinessAgent.checklist.instructions.blocked", {
          count: instructions.blocked,
        })
      : null,
  ].filter((part) => part !== null)
  const instructionSummary = [
    t("metaBusinessAgent.checklist.instructions.total", {
      count: instructionTotal,
    }),
    instructionStatusParts.join(", "),
  ]
    .filter(Boolean)
    .join(" · ")

  const adminTooltip = t("metaBusinessAgent.adminOnly")
  const editLabel = (isDone: boolean, doneLabel: string) =>
    isDone ? doneLabel : t("actions.add")

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("metaBusinessAgent.checklist.title")}</CardTitle>
        <CardDescription>
          {t("metaBusinessAgent.checklist.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col">
        <ChecklistRow
          isDone={CHECKLIST_ITEM_DONE.businessInfo(checklist)}
          summary={
            businessInfo.filledFields > 0
              ? t("metaBusinessAgent.checklist.businessInfo.summary", {
                  count: businessInfo.filledFields,
                })
              : t("metaBusinessAgent.checklist.businessInfo.empty")
          }
          title={t("metaBusinessAgent.checklist.businessInfo.title")}
        >
          <AdminOnly isDisabled={!canManage} tooltip={adminTooltip}>
            <Button
              disabled={!canManage}
              onClick={() => onOpen("businessInfo")}
              size="sm"
              type="button"
              variant="outline"
            >
              {editLabel(businessInfo.filledFields > 0, t("actions.edit"))}
            </Button>
          </AdminOnly>
        </ChecklistRow>
        <ChecklistRow
          isDone={CHECKLIST_ITEM_DONE.faqs(checklist)}
          summary={
            faqs.count > 0
              ? t("metaBusinessAgent.checklist.faqs.summary", {
                  count: faqs.count,
                })
              : t("metaBusinessAgent.checklist.faqs.empty")
          }
          title={t("metaBusinessAgent.checklist.faqs.title")}
        >
          <AdminOnly isDisabled={!canManage} tooltip={adminTooltip}>
            <Button
              disabled={!canManage}
              onClick={() => onOpen("faqs")}
              size="sm"
              type="button"
              variant="outline"
            >
              {editLabel(faqs.count > 0, t("actions.manage"))}
            </Button>
          </AdminOnly>
        </ChecklistRow>
        <ChecklistRow
          isDone={CHECKLIST_ITEM_DONE.instructions(checklist)}
          summary={
            instructionTotal > 0
              ? instructionSummary
              : t("metaBusinessAgent.checklist.instructions.empty")
          }
          title={t("metaBusinessAgent.checklist.instructions.title")}
        >
          <AdminOnly isDisabled={!canManage} tooltip={adminTooltip}>
            <Button
              disabled={!canManage}
              onClick={() => onOpen("instructions")}
              size="sm"
              type="button"
              variant="outline"
            >
              {editLabel(instructionTotal > 0, t("actions.manage"))}
            </Button>
          </AdminOnly>
        </ChecklistRow>
        <ChecklistRow
          isDone={isStoreConnected}
          summary={t(STORE_SUMMARY_KEYS[storeStatus])}
          title={t("metaBusinessAgent.checklist.storeConnection.title")}
        >
          <AdminOnly isDisabled={!canManage} tooltip={adminTooltip}>
            <div className="flex items-center gap-2">
              {isStoreConnected || storeStatus === "failed" ? (
                <Button
                  disabled={!canManage}
                  onClick={onDisconnectStore}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t("actions.disconnect")}
                </Button>
              ) : null}
              {isStoreConnected ? null : (
                <Button
                  disabled={!canManage || isStoreBusy(storeStatus)}
                  onClick={() => onOpen("storeConnection")}
                  size="sm"
                  type="button"
                >
                  {isStoreBusy(storeStatus) ? (
                    <Loader2Icon aria-hidden className="size-4 animate-spin" />
                  ) : null}
                  {storeStatus === "failed"
                    ? t("actions.retry")
                    : t("actions.connect")}
                </Button>
              )}
            </div>
          </AdminOnly>
        </ChecklistRow>
      </CardContent>
    </Card>
  )
}
