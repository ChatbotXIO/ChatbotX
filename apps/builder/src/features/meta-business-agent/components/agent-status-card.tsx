"use client"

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
import { type ReactNode, useState } from "react"
import {
  AGENT_STATE_CONFIG,
  type AgentCardState,
  type AgentStateKey,
  CARD_ACTION_LABEL_KEYS,
  type CardActionId,
  type CardPill,
} from "../lib/panel-state"
import { SUCCESS_PILL_CLASS, WARNING_PILL_CLASS } from "../lib/pill-classes"
import { TestDisclosure } from "./test-disclosure"

type AgentStatusCardProps = {
  state: AgentCardState
  /** Set once the agent exists; decides the pill, the text and the buttons. */
  agentState: AgentStateKey | null
  primary: CardActionId | null
  secondary: CardActionId | null
  unavailableReason: string | null
  /** Translated reason a load failed; only read in the `loadFailed` state. */
  loadErrorMessage: string | null
  essentialsDone: number
  essentialsTotal: number
  /** Test numbers on the list; `null` when it could not be read. */
  testNumberCount: number | null
  canManage: boolean
  isCheckingAgain: boolean
  whatsappManagerUrl: string
  reconnectUrl: string
  onAction: (action: CardActionId) => void
}

type CopyKeys = { title: string; description: string }

/** Title and description of every state before the agent exists. */
const PRE_AGENT_COPY = {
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
  preparingStale: {
    title: "metaBusinessAgent.states.preparingStale.title",
    description: "metaBusinessAgent.states.preparingStale.description",
  },
  termsRequired: {
    title: "metaBusinessAgent.states.termsRequired.title",
    description: "metaBusinessAgent.states.termsRequired.description",
  },
  unavailable: {
    title: "metaBusinessAgent.states.unavailable.title",
    description: "metaBusinessAgent.states.unavailable.noReason",
  },
} as const satisfies Partial<Record<AgentCardState, CopyKeys>>

type PreAgentState = keyof typeof PRE_AGENT_COPY

const isPreAgentState = (state: AgentCardState): state is PreAgentState =>
  Object.hasOwn(PRE_AGENT_COPY, state)

type PillStyle = { className: string | undefined; labelKey: string }

const PILL_BY_KIND = {
  off: { className: undefined, labelKey: "metaBusinessAgent.status.off" },
  onTestNumbers: {
    className: WARNING_PILL_CLASS,
    labelKey: "metaBusinessAgent.status.onTestNumbers",
  },
  onEveryone: {
    className: SUCCESS_PILL_CLASS,
    labelKey: "metaBusinessAgent.status.onEveryone",
  },
} as const satisfies Record<CardPill, PillStyle>

/** The primary action is an outline button when it stops something. */
const isQuietAction = (action: CardActionId): boolean => action === "turnOff"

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

const ActionButton = ({
  action,
  variant,
  onAction,
}: {
  action: CardActionId
  variant: "default" | "outline"
  onAction: (action: CardActionId) => void
}) => {
  const t = useTranslations()
  return (
    <Button onClick={() => onAction(action)} type="button" variant={variant}>
      {t(CARD_ACTION_LABEL_KEYS[action])}
    </Button>
  )
}

const CheckAgainButton = ({
  isCheckingAgain,
  onAction,
}: Pick<AgentStatusCardProps, "isCheckingAgain" | "onAction">) => {
  const t = useTranslations()
  return (
    <Button
      disabled={isCheckingAgain}
      onClick={() => onAction("checkAgain")}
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

/** The buttons of a state before the agent exists. A member gets the note instead of a write. */
function PreAgentAction(props: AgentStatusCardProps) {
  const t = useTranslations()
  const { canManage, state } = props

  if (
    state === "unavailable" ||
    state === "loadFailed" ||
    state === "preparingStale"
  ) {
    return <CheckAgainButton {...props} />
  }
  if (!canManage) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("metaBusinessAgent.adminOnlyNote")}
      </p>
    )
  }
  if (state === "notSetUp") {
    return (
      <ActionButton
        action="setUp"
        onAction={props.onAction}
        variant="default"
      />
    )
  }
  if (state === "noAccess") {
    return (
      <Link
        className={buttonVariants({ variant: "outline" })}
        href={props.reconnectUrl}
      >
        {t("metaBusinessAgent.states.noAccess.action")}
      </Link>
    )
  }
  return null
}

const resolvePreAgentDescription = (
  t: ReturnType<typeof useTranslations>,
  props: AgentStatusCardProps,
  copy: CopyKeys,
): string => {
  if (props.state === "loadFailed" && props.loadErrorMessage) {
    return props.loadErrorMessage
  }
  return t(copy.description)
}

/** The agent exists: pill, one state-specific line, one primary action and the essentials bar. */
function AgentStateCard(
  props: AgentStatusCardProps & { agentState: AgentStateKey },
) {
  const t = useTranslations()
  const { agentState, canManage, primary, secondary } = props
  const config = AGENT_STATE_CONFIG[agentState]
  const pill = PILL_BY_KIND[config.pill]
  const descriptionKey = ((): string => {
    if (
      props.testNumberCount === null &&
      "unknownCountDescriptionKey" in config
    ) {
      return config.unknownCountDescriptionKey
    }
    return !canManage && "memberDescriptionKey" in config
      ? config.memberDescriptionKey
      : config.descriptionKey
  })()
  const progressLabel = t("metaBusinessAgent.status.essentials", {
    done: props.essentialsDone,
    total: props.essentialsTotal,
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("metaBusinessAgent.title")}
          <Badge
            className={pill.className}
            variant={config.pill === "off" ? "secondary" : undefined}
          >
            {t(pill.labelKey)}
          </Badge>
        </CardTitle>
        <CardDescription>
          {t(descriptionKey, { count: props.testNumberCount ?? 0 })}
        </CardDescription>
        <CardAction className="flex flex-wrap items-center gap-2">
          {primary ? (
            <ActionButton
              action={primary}
              onAction={props.onAction}
              variant={isQuietAction(primary) ? "outline" : "default"}
            />
          ) : null}
          {secondary ? (
            <ActionButton
              action={secondary}
              onAction={props.onAction}
              variant="outline"
            />
          ) : null}
          {canManage ? null : (
            <span className="text-muted-foreground text-sm">
              {t("metaBusinessAgent.adminOnlyNote")}
            </span>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex items-center gap-3">
        <Progress
          aria-label={progressLabel}
          className="flex-1"
          value={(props.essentialsDone / props.essentialsTotal) * 100}
        />
        <span className="shrink-0 text-muted-foreground text-sm">
          {progressLabel}
        </span>
      </CardContent>
    </Card>
  )
}

export function AgentStatusCard(props: AgentStatusCardProps) {
  const t = useTranslations()
  const [isTechnicalOpen, setIsTechnicalOpen] = useState(false)
  const { state, agentState } = props

  if (agentState !== null) {
    return <AgentStateCard {...props} agentState={agentState} />
  }

  if (!isPreAgentState(state)) {
    return null
  }
  const copy = PRE_AGENT_COPY[state]
  const description = resolvePreAgentDescription(t, props, copy)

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
          {t(copy.title)}
        </CardTitle>
        {state === "termsRequired" ? null : (
          <CardDescription>{description}</CardDescription>
        )}
      </CardHeader>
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
      ) : (
        <CardContent className="flex flex-col gap-3">
          <PreAgentAction {...props} />
          {state === "unavailable" && props.unavailableReason ? (
            <TestDisclosure
              isOpen={isTechnicalOpen}
              onToggle={() => setIsTechnicalOpen((open) => !open)}
              title={t("metaBusinessAgent.states.unavailable.technicalDetails")}
            >
              <p className="break-words text-muted-foreground text-xs">
                {t("metaBusinessAgent.states.unavailable.reason", {
                  reason: props.unavailableReason,
                })}
              </p>
            </TestDisclosure>
          ) : null}
        </CardContent>
      )}
    </Card>
  )
}
