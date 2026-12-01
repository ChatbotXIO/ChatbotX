"use client"

import { CHECKLIST_ITEM_DONE } from "@chatbotx.io/business/meta-business-agent/schema"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { ExternalLinkIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { AdminOnly } from "@/components/admin-only"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import type { AgentOverviewResource } from "../schema/agent"

/** Everything the card can show: the agent's statuses plus two client-side states. */
export type AgentCardState =
  | AgentOverviewResource["status"]
  | "preparing"
  | "loadFailed"

type AgentCardAgentState = Extract<
  AgentCardState,
  "off" | "live" | "liveForTestNumbers"
>

type AgentStatusCardProps = {
  state: AgentCardState
  unavailableReason: string | null
  /** Translated reason a load failed; only read in the `loadFailed` state. */
  loadErrorMessage: string | null
  doneCount: number
  canManage: boolean
  isCheckingAgain: boolean
  whatsappManagerUrl: string
  reconnectUrl: string
  onSetUp: () => void
  onCheckAgain: () => void
  onGoLive: () => void
  onTurnOff: () => void
}

const TOTAL_STEPS = Object.keys(CHECKLIST_ITEM_DONE).length
const PROGRESS_STEP = 100 / TOTAL_STEPS

type CopyKeys = { title: string; description: string }

/** Title and description of every state; the agent's own states share the card title. */
const STATE_COPY = {
  live: {
    title: "metaBusinessAgent.title",
    description: "metaBusinessAgent.status.liveDescription",
  },
  liveForTestNumbers: {
    title: "metaBusinessAgent.title",
    description: "metaBusinessAgent.status.testNumbersDescription",
  },
  off: {
    title: "metaBusinessAgent.title",
    description: "metaBusinessAgent.status.offDescription",
  },
  loadFailed: {
    title: "metaBusinessAgent.states.loadFailed.title",
    description: "metaBusinessAgent.states.loadFailed.description",
  },
  noAccess: {
    title: "metaBusinessAgent.states.noAccess.title",
    description: "metaBusinessAgent.states.noAccess.description",
  },
  notSetUp: {
    title: "metaBusinessAgent.states.notSetUp.title",
    description: "metaBusinessAgent.states.notSetUp.description",
  },
  notSupported: {
    title: "metaBusinessAgent.states.notSupported.title",
    description: "metaBusinessAgent.states.notSupported.description",
  },
  preparing: {
    title: "metaBusinessAgent.states.preparing.title",
    description: "metaBusinessAgent.states.preparing.description",
  },
  termsRequired: {
    title: "metaBusinessAgent.states.termsRequired.title",
    description: "metaBusinessAgent.states.termsRequired.description",
  },
  unavailable: {
    title: "metaBusinessAgent.states.unavailable.title",
    description: "metaBusinessAgent.states.unavailable.noReason",
  },
} as const satisfies Record<AgentCardState, CopyKeys>

export const isAgentState = (
  state: AgentCardState,
): state is AgentCardAgentState =>
  state === "off" || state === "live" || state === "liveForTestNumbers"

/** States before the agent exists: their action sits below the description. */
const isPreSetupActionState = (state: AgentCardState): boolean =>
  state === "notSetUp" ||
  state === "unavailable" ||
  state === "noAccess" ||
  state === "loadFailed"

type PillStyle = { className: string | undefined; labelKey: string }

const PILL_BY_STATE = {
  live: {
    className: SUCCESS_PILL_CLASS,
    labelKey: "metaBusinessAgent.status.live",
  },
  liveForTestNumbers: {
    className: WARNING_PILL_CLASS,
    labelKey: "metaBusinessAgent.status.testNumbers",
  },
  off: { className: undefined, labelKey: "metaBusinessAgent.status.off" },
} as const satisfies Record<AgentCardAgentState, PillStyle>

const ExternalButton = ({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) => (
  <Link
    className={buttonVariants({ variant: "outline" })}
    href={href}
    rel="noopener"
    target="_blank"
  >
    {children}
    <ExternalLinkIcon aria-hidden className="size-3.5" />
  </Link>
)

const CheckAgainButton = ({
  isCheckingAgain,
  onCheckAgain,
}: Pick<AgentStatusCardProps, "isCheckingAgain" | "onCheckAgain">) => {
  const t = useTranslations()
  return (
    <Button
      disabled={isCheckingAgain}
      onClick={onCheckAgain}
      type="button"
      variant="outline"
    >
      {isCheckingAgain ? (
        <Loader2Icon aria-hidden className="size-4 animate-spin" />
      ) : null}
      {t("metaBusinessAgent.checkAgain")}
    </Button>
  )
}

type AdminButtonProps = {
  canManage: boolean
  label: string
  onClick?: () => void
  variant?: "outline"
}

/** A main action only a super admin may use; members see it disabled with a tooltip. */
const AdminButton = ({
  canManage,
  label,
  onClick,
  variant,
}: AdminButtonProps) => {
  const t = useTranslations()
  return (
    <AdminOnly
      isDisabled={!canManage}
      tooltip={t("metaBusinessAgent.adminOnly")}
    >
      <Button
        disabled={!canManage}
        onClick={onClick}
        type="button"
        variant={variant}
      >
        {label}
      </Button>
    </AdminOnly>
  )
}

/** The one main action of a state, if it has one. */
function StateAction(props: AgentStatusCardProps) {
  const t = useTranslations()
  const { canManage } = props

  switch (props.state) {
    case "notSetUp":
      return (
        <AdminButton
          canManage={canManage}
          label={t("metaBusinessAgent.states.notSetUp.action")}
          onClick={props.onSetUp}
        />
      )
    case "off":
    case "liveForTestNumbers":
      return (
        <AdminButton
          canManage={canManage}
          label={t("metaBusinessAgent.status.goLive")}
          onClick={props.onGoLive}
        />
      )
    case "live":
      return (
        <AdminButton
          canManage={canManage}
          label={t("metaBusinessAgent.status.turnOff")}
          onClick={props.onTurnOff}
          variant="outline"
        />
      )
    case "noAccess":
      return canManage ? (
        <Link
          className={buttonVariants({ variant: "outline" })}
          href={props.reconnectUrl}
        >
          {t("metaBusinessAgent.states.noAccess.action")}
        </Link>
      ) : (
        <AdminButton
          canManage={false}
          label={t("metaBusinessAgent.states.noAccess.action")}
          variant="outline"
        />
      )
    case "unavailable":
    case "loadFailed":
      return <CheckAgainButton {...props} />
    default:
      return null
  }
}

const resolveDescription = (
  t: ReturnType<typeof useTranslations>,
  props: AgentStatusCardProps,
): string => {
  if (props.state === "unavailable" && props.unavailableReason) {
    return t("metaBusinessAgent.states.unavailable.reason", {
      reason: props.unavailableReason,
    })
  }
  if (props.state === "loadFailed" && props.loadErrorMessage) {
    return props.loadErrorMessage
  }
  return t(STATE_COPY[props.state].description)
}

export function AgentStatusCard(props: AgentStatusCardProps) {
  const t = useTranslations()
  const { state, doneCount } = props
  const description = resolveDescription(t, props)
  const progressLabel = t("metaBusinessAgent.status.progress", {
    done: doneCount,
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {state === "preparing" ? (
            <Loader2Icon
              aria-label={t("actions.loading")}
              className="size-4 animate-spin"
            />
          ) : null}
          {t(STATE_COPY[state].title)}
          {isAgentState(state) ? (
            <Badge
              className={PILL_BY_STATE[state].className}
              variant={state === "off" ? "secondary" : undefined}
            >
              {t(PILL_BY_STATE[state].labelKey)}
            </Badge>
          ) : null}
        </CardTitle>
        {state === "termsRequired" ? null : (
          <CardDescription>{description}</CardDescription>
        )}
        {isAgentState(state) ? (
          <CardAction>
            <StateAction {...props} />
          </CardAction>
        ) : null}
      </CardHeader>
      {isAgentState(state) ? (
        <CardContent className="flex items-center gap-3">
          <Progress
            aria-label={progressLabel}
            className="flex-1"
            value={doneCount * PROGRESS_STEP}
          />
          <span className="shrink-0 text-muted-foreground text-sm">
            {progressLabel}
          </span>
        </CardContent>
      ) : null}
      {isPreSetupActionState(state) ? (
        <CardContent className="flex">
          <StateAction {...props} />
        </CardContent>
      ) : null}
      {state === "termsRequired" ? (
        <CardContent className="flex flex-col gap-3">
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>{description}</AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-2">
            <ExternalButton href={props.whatsappManagerUrl}>
              {t("metaBusinessAgent.states.termsRequired.open")}
            </ExternalButton>
            <CheckAgainButton {...props} />
          </div>
        </CardContent>
      ) : null}
    </Card>
  )
}
