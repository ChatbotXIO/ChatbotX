"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { matchTurnsToReplies, type ReplyTiming } from "../lib/match-test-turns"
import { readableStepToolName } from "../lib/step-tool-name"
import type { testStepsResource } from "../schema/test-steps"
import { TestDisclosure } from "./test-disclosure"

type TestTurn = z.infer<typeof testStepsResource>["turns"][number]
type TestStep = TestTurn["steps"][number]
type StepStatus = NonNullable<TestStep["status"]>

type TestStepsProps = {
  workspaceId: string
  inboxId: string
  conversationId: string
  /** The reply these steps explain. */
  replyId: number
  /** Every reply of the chat: turns are matched to replies one-to-one. */
  replies: readonly ReplyTiming[]
  /** Only the newest reply may offer "Check again". */
  isLatestReply: boolean
}

const STEP_STATUS_KEYS = {
  success: "metaBusinessAgent.testChat.steps.statusSuccess",
  error: "metaBusinessAgent.testChat.steps.statusError",
  timeout: "metaBusinessAgent.testChat.steps.statusTimeout",
} as const satisfies Record<StepStatus, string>

const MS_PER_SECOND = 1000

const seconds = (ms: number | null): string | null =>
  ms === null ? null : (ms / MS_PER_SECOND).toFixed(1)

type Translate = ReturnType<typeof useTranslations>

const stepLabel = (step: TestStep, t: Translate): string => {
  if (step.kind === "model") {
    return t("metaBusinessAgent.testChat.steps.model")
  }
  const toolName = readableStepToolName(step.toolName ?? "")
  if (!step.status) {
    return t("metaBusinessAgent.testChat.steps.tool", { toolName })
  }
  return t("metaBusinessAgent.testChat.steps.toolWithStatus", {
    toolName,
    status: t(STEP_STATUS_KEYS[step.status]),
  })
}

type StepLineProps = { step: TestStep }

function StepLine({ step }: StepLineProps) {
  const t = useTranslations()
  const duration = seconds(step.latencyMs)
  const label = stepLabel(step, t)
  return (
    <li className="text-sm">
      {label}
      {duration
        ? ` · ${t("metaBusinessAgent.testChat.steps.seconds", { seconds: duration })}`
        : null}
    </li>
  )
}

type TechnicalTextProps = { label: string; value: string | null }

const TechnicalText = ({ label, value }: TechnicalTextProps) =>
  value ? (
    <div>
      <p className="text-muted-foreground text-xs">{label}</p>
      <pre className="whitespace-pre-wrap break-words text-xs">{value}</pre>
    </div>
  ) : null

function TurnTechnicalDetails({ turn }: { turn: TestTurn }) {
  const t = useTranslations()
  const [isOpen, setIsOpen] = useState(false)
  const total = seconds(turn.latencyMs)
  return (
    <TestDisclosure
      isOpen={isOpen}
      onToggle={() => setIsOpen((open) => !open)}
      title={t("metaBusinessAgent.testChat.steps.technicalDetails")}
    >
      <div className="flex flex-col gap-2 text-muted-foreground">
        {turn.steps.map((step, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id
          <div className="flex flex-col gap-1" key={index}>
            <TechnicalText
              label={t("metaBusinessAgent.testChat.steps.rawToolName")}
              value={step.toolName}
            />
            <TechnicalText
              label={t("metaBusinessAgent.testChat.steps.toolInput")}
              value={step.toolInput}
            />
            <TechnicalText
              label={t("metaBusinessAgent.testChat.steps.toolOutput")}
              value={step.toolOutput}
            />
            <TechnicalText
              label={t("metaBusinessAgent.testChat.steps.modelOutput")}
              value={step.modelOutputPreview}
            />
            {step.truncated ? (
              <p className="text-xs">
                {t("metaBusinessAgent.testChat.steps.truncated")}
              </p>
            ) : null}
          </div>
        ))}
        <p className="break-all text-xs">
          {t("metaBusinessAgent.testChat.steps.turnId", {
            turnId: turn.turnId,
          })}
          {total
            ? ` · ${t("metaBusinessAgent.testChat.steps.totalSeconds", { seconds: total })}`
            : null}
        </p>
      </div>
    </TestDisclosure>
  )
}

function TurnSteps({ turn }: { turn: TestTurn }) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1">
        {turn.steps.map((step, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id
          <StepLine key={index} step={step} />
        ))}
      </ul>
      <TurnTechnicalDetails turn={turn} />
    </div>
  )
}

function StepsBody({
  workspaceId,
  inboxId,
  conversationId,
  replyId,
  replies,
  isLatestReply,
}: TestStepsProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const [showAll, setShowAll] = useState(false)
  const [hasCheckedAgain, setHasCheckedAgain] = useState(false)
  // Steps are sensitive: dropped from the cache as soon as this section closes.
  const query = useInfiniteQuery({
    ...orpc.metaBusinessAgentAPIs.listTestSteps.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        inboxId,
        conversationId,
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
    gcTime: 0,
  })

  if (query.isPending) {
    return <Skeleton className="h-16 w-full" />
  }
  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-1">
        <p className="text-destructive text-sm" role="alert">
          {errorMessage(query.error)}
        </p>
        <Button
          onClick={() => query.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("actions.retry")}
        </Button>
      </div>
    )
  }

  const turns = (query.data?.pages ?? []).flatMap((page) => page.turns)
  const loadMore = query.hasNextPage ? (
    <Button
      disabled={query.isFetchingNextPage}
      onClick={() => query.fetchNextPage()}
      size="sm"
      type="button"
      variant="outline"
    >
      {t("metaBusinessAgent.testChat.steps.loadMore")}
    </Button>
  ) : null

  if (showAll) {
    return (
      <div className="flex flex-col items-start gap-3">
        {turns.map((turn) => (
          <TurnSteps key={turn.turnId} turn={turn} />
        ))}
        {loadMore}
      </div>
    )
  }

  const matchedTurnId = matchTurnsToReplies(
    replies,
    turns.map((turn) => ({
      turnId: turn.turnId,
      startedAtMs: turn.timestamp ? turn.timestamp.getTime() : null,
    })),
  ).get(replyId)
  const matchedTurn = turns.find((turn) => turn.turnId === matchedTurnId)

  if (matchedTurn && matchedTurn.steps.length > 0) {
    return <TurnSteps turn={matchedTurn} />
  }

  // Either no turn belongs to this reply or its steps are not there yet.
  const canCheckAgain = isLatestReply && !hasCheckedAgain
  return (
    <div className="flex flex-col items-start gap-1">
      <p className="text-muted-foreground text-sm">
        {t("metaBusinessAgent.testChat.steps.unavailable")}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {canCheckAgain ? (
          <Button
            disabled={query.isFetching}
            onClick={() => {
              setHasCheckedAgain(true)
              query.refetch()
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.testChat.steps.checkAgain")}
          </Button>
        ) : null}
        <Button
          className="h-auto p-0 text-sm"
          onClick={() => setShowAll(true)}
          type="button"
          variant="link"
        >
          {t("metaBusinessAgent.testChat.steps.seeAll")}
        </Button>
      </div>
    </div>
  )
}

/** "Why did the AI answer this way?" under one reply. Admin only: the caller must not render it for members. */
export function TestSteps(props: TestStepsProps) {
  const t = useTranslations()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <TestDisclosure
      isOpen={isOpen}
      onToggle={() => setIsOpen((open) => !open)}
      title={t("metaBusinessAgent.testChat.steps.title")}
    >
      <StepsBody {...props} />
    </TestDisclosure>
  )
}
