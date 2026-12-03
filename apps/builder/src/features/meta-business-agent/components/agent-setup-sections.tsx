"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import { ChevronDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type ReactNode, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import type { MetaLinks } from "../lib/meta-links"
import {
  buildAudienceRow,
  buildBehaviourRow,
  buildConnectionsRow,
  buildKnowledgeRows,
  buildNoReplyRow,
  buildStoreRow,
  type Checklist,
  type RowActionKind,
  type RowSpec,
  type SetupRowId,
  type SetupRowsInput,
  type SetupSummary,
} from "../lib/setup-rows"
import type { AgentOverviewResource } from "../schema/agent"
import { OptionalBadge } from "./optional-badge"
import { SetupRow } from "./setup-row"

type AgentSetupSectionsProps = {
  workspaceId: string
  inboxId: string
  canManage: boolean
  status: AgentOverviewResource["status"]
  checklist: Checklist
  /** `undefined` while the setup summary loads. */
  summary: SetupSummary | undefined
  onOpen: (row: SetupRowId) => void
  onDisconnectStore: () => void
  links: Pick<MetaLinks, "routing">
  /** Polling for the store connection gave up while it was still changing. */
  isStoreCheckStale: boolean
  onCheckStoreAgain: () => void
  /** Polling for the websites being read gave up while one was still reading. */
  isWebsiteCheckStale: boolean
  onCheckWebsitesAgain: () => void
}

/** The show / hide button of a section, in the card header's action slot. */
function SectionToggle() {
  const t = useTranslations()
  return (
    <CardAction>
      <CollapsibleTrigger
        aria-label={t("metaBusinessAgent.setup.toggleSection")}
        className={buttonVariants({ variant: "ghost", size: "icon" })}
      >
        <ChevronDownIcon aria-hidden className="size-4" />
      </CollapsibleTrigger>
    </CardAction>
  )
}

type SectionProps = {
  titleKey: string
  descriptionKey: string
  children: ReactNode
}

/** A collapsible group of rows: one Card per section, never nested. */
function Section({ titleKey, descriptionKey, children }: SectionProps) {
  const t = useTranslations()
  return (
    <Collapsible defaultOpen>
      <Card>
        <CardHeader>
          <CardTitle>{t(titleKey)}</CardTitle>
          <CardDescription>{t(descriptionKey)}</CardDescription>
          <SectionToggle />
        </CardHeader>
        <CollapsibleContent>
          <CardContent>{children}</CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}

type RowListProps = {
  specs: RowSpec[]
  inboxUrl: string
  metaLinks: Pick<MetaLinks, "routing">
  onAction: (spec: RowSpec, kind: RowActionKind) => void
}

const RowList = ({ specs, inboxUrl, metaLinks, onAction }: RowListProps) => (
  <ul className="flex flex-col">
    {specs.map((spec) => (
      <SetupRow
        inboxUrl={inboxUrl}
        key={spec.id}
        metaLinks={metaLinks}
        onAction={(kind) => onAction(spec, kind)}
        spec={spec}
      />
    ))}
  </ul>
)

type UsageLimitsSectionProps = Pick<
  AgentSetupSectionsProps,
  "workspaceId" | "inboxId" | "canManage" | "onOpen"
>

/** Collapsed by default: the limits are read from Meta only once it is opened. */
function UsageLimitsSection({
  workspaceId,
  inboxId,
  canManage,
  onOpen,
}: UsageLimitsSectionProps) {
  const t = useTranslations()
  const [isOpen, setIsOpen] = useState(false)
  const budget = useQuery(
    orpc.metaBusinessAgentAPIs.getBudget.queryOptions({
      enabled: isOpen,
      input: { workspaceId, inboxId },
    }),
  )
  const data = budget.data

  const summaryText = ((): string | null => {
    if (data === undefined) {
      return null
    }
    if (data.state === "unavailable") {
      return t("metaBusinessAgent.setup.usageLimits.unknown")
    }
    // A portfolio without a name reads "your whole business account", never a blank.
    const named = data.portfolioName !== null
    const portfolio = data.portfolioName ?? ""
    if (data.budgets.length === 0) {
      return named
        ? t("metaBusinessAgent.setup.usageLimits.noLimit", { portfolio })
        : t("metaBusinessAgent.setup.usageLimits.noLimitUnnamed")
    }
    return named
      ? t("metaBusinessAgent.setup.usageLimits.limits", {
          count: data.budgets.length,
          portfolio,
        })
      : t("metaBusinessAgent.setup.usageLimits.limitsUnnamed", {
          count: data.budgets.length,
        })
  })()

  return (
    <Collapsible onOpenChange={setIsOpen} open={isOpen}>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {t("metaBusinessAgent.setup.usageLimits.title")}
            <OptionalBadge />
          </CardTitle>
          <CardDescription>
            {t("metaBusinessAgent.setup.usageLimits.description")}
          </CardDescription>
          <SectionToggle />
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {budget.isPending ? (
                <Skeleton className="h-5 w-64 max-w-full" />
              ) : null}
              {budget.isError ? (
                <span className="text-destructive text-sm" role="alert">
                  {t("metaBusinessAgent.setup.usageLimits.loadFailed")}
                </span>
              ) : null}
              {summaryText === null ? null : (
                <span className="text-muted-foreground text-sm">
                  {summaryText}
                </span>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {budget.isError ? (
                  <Button
                    disabled={budget.isFetching}
                    onClick={() => budget.refetch()}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("metaBusinessAgent.checkAgain")}
                  </Button>
                ) : null}
                <Button
                  onClick={() => onOpen("usageLimits")}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t(
                    canManage
                      ? "metaBusinessAgent.setup.change"
                      : "actions.view",
                  )}
                </Button>
              </div>
            </div>
            <p className="text-muted-foreground text-xs">
              {t("metaBusinessAgent.usageLimits.limitReached")}
            </p>
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  )
}

/**
 * The four sections that replaced phase 1's checklist: what the AI knows, what
 * it can do, who it answers and its usage limits. Members see the same rows
 * without buttons they cannot use.
 */
export function AgentSetupSections({
  workspaceId,
  inboxId,
  canManage,
  status,
  checklist,
  summary,
  onOpen,
  onDisconnectStore,
  links,
  isStoreCheckStale,
  onCheckStoreAgain,
  isWebsiteCheckStale,
  onCheckWebsitesAgain,
}: AgentSetupSectionsProps) {
  const isStoreFailed = checklist.storeConnection.status === "failed"
  // The overview only carries the status: the reason lives on the connection.
  const storeConnection = useQuery(
    orpc.metaBusinessAgentAPIs.getStoreConnection.queryOptions({
      enabled: isStoreFailed,
      input: { workspaceId, inboxId },
    }),
  )
  const t = useTranslations()
  const input: SetupRowsInput = {
    t,
    checklist,
    summary,
    status,
    canManage,
    isStoreCheckStale,
    isWebsiteCheckStale,
    storeErrorCode: storeConnection.data?.errorCode ?? null,
  }
  const inboxUrl = `/space/${workspaceId}/inbox`
  const handleAction = (spec: RowSpec, kind: RowActionKind) => {
    if (kind === "disconnectStore") {
      onDisconnectStore()
    } else if (kind === "checkAgain") {
      if (spec.id === "websites") {
        onCheckWebsitesAgain()
      } else {
        onCheckStoreAgain()
      }
    } else {
      onOpen(spec.id)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Section
        descriptionKey="metaBusinessAgent.setup.knows.description"
        titleKey="metaBusinessAgent.setup.knows.title"
      >
        <RowList
          inboxUrl={inboxUrl}
          metaLinks={links}
          onAction={handleAction}
          specs={buildKnowledgeRows(input)}
        />
      </Section>
      <Section
        descriptionKey="metaBusinessAgent.setup.canDo.description"
        titleKey="metaBusinessAgent.setup.canDo.title"
      >
        <RowList
          inboxUrl={inboxUrl}
          metaLinks={links}
          onAction={handleAction}
          specs={[buildStoreRow(input), buildConnectionsRow(input)]}
        />
      </Section>
      <Section
        descriptionKey="metaBusinessAgent.setup.answers.description"
        titleKey="metaBusinessAgent.setup.answers.title"
      >
        <RowList
          inboxUrl={inboxUrl}
          metaLinks={links}
          onAction={handleAction}
          specs={[
            buildAudienceRow(input),
            buildNoReplyRow(input),
            buildBehaviourRow(input),
          ]}
        />
      </Section>
      <UsageLimitsSection
        canManage={canManage}
        inboxId={inboxId}
        onOpen={onOpen}
        workspaceId={workspaceId}
      />
    </div>
  )
}
