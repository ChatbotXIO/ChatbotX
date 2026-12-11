"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type Dispatch, useEffect, useRef, useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { orpc } from "@/lib/orpc/query"
import { usePostTextCall } from "../../hooks/use-post-text-call"
import { usePostsAiErrorMessage } from "../../hooks/use-posts-ai-error-message"
import type {
  GuidedFlowAction,
  GuidedFlowState,
  GuidedVariant,
} from "../../lib/guided-flow-state"
import { MAX_AI_INPUT_CHARS, PREVIOUS_VERSIONS_USED } from "../../lib/limits"
import { AiChip } from "../ai-chip"
import { ChoiceCard } from "../choice-card"
import { FillFactDialog } from "../missing-facts"
import { SelfServeButton } from "../self-serve-button"
import { GapText } from "./gap-text"
import { GroupLabel, GuidedScreen, GuidedTitle } from "./guided-screen"
import { segmentPanelId, segmentTabId } from "./segment-tabs"
import { VariantTabs } from "./variant-tabs"

export const StepWrite = ({
  autoStart,
  dispatch,
  header,
  onNext,
  state,
  workspaceId,
}: {
  /** The seller just picked the idea: write at once instead of waiting for the button. */
  autoStart: boolean
  dispatch: Dispatch<GuidedFlowAction>
  header: React.ReactNode
  onNext: () => void
  state: GuidedFlowState
  workspaceId: string
}) => {
  const t = useTranslations()
  const errorMessage = usePostsAiErrorMessage()
  const { idea, opening, openings, variants } = state
  const [activeProvider, setActiveProvider] = useState<
    GuidedVariant["provider"] | undefined
  >(variants[0]?.provider)
  const [editing, setEditing] = useState(false)
  const [fillName, setFillName] = useState<string | null>(null)
  const active =
    variants.find((variant) => variant.provider === activeProvider) ??
    variants[0]

  // An answer that arrives after the seller moved to another idea, opening or
  // page is for something no longer on screen: it is dropped.
  const latest = useRef(state)
  latest.current = state
  const openingsRequest = useMutation(
    orpc.socialPostsAiAPIs.privateSuggestOpeningsAPI.mutationOptions({
      onSuccess: (result, variables) => {
        if (variables.idea.id === latest.current.idea?.id) {
          dispatch({ openings: result.openings, type: "setOpenings" })
        }
      },
    }),
  )
  const draftRequest = useMutation(
    orpc.socialPostsAiAPIs.privateDraftFromIdeaAPI.mutationOptions({
      onSuccess: (result, variables) => {
        if (
          variables.idea.id === latest.current.idea?.id &&
          variables.opening === latest.current.opening
        ) {
          dispatch({
            missingFacts: result.missingFacts,
            type: "setDraft",
            variants: result.variants,
          })
        }
      },
    }),
  )
  const language = state.language ?? undefined
  const editRequest = usePostTextCall(workspaceId, { language })

  // `fresh`: the seller pressed "Try again", so a remembered failure must not be replayed.
  const askOpenings = (fresh = false) => {
    if (idea) {
      openingsRequest.mutate({
        destination: state.destinationIds[0],
        idea,
        idempotencyKey: fresh ? crypto.randomUUID() : undefined,
        language,
        workspaceId,
      })
    }
  }
  const askDraft = (previous?: string[], fresh = false) => {
    if (idea && opening) {
      draftRequest.mutate({
        destinations: state.destinationIds,
        idea,
        idempotencyKey: fresh ? crypto.randomUUID() : undefined,
        language,
        opening,
        previous,
        workspaceId,
      })
    }
  }

  // Both calls are paid. Nothing is asked just because this step was shown (a
  // saved or resumed flow shows it again): the seller's press starts them,
  // either picking the idea in step 1 (`autoStart`) or this step's button.
  // After that press, the draft follows the openings, and follows each opening
  // the seller picks, once per idea and opening; a failure waits for "Try again".
  const [started, setStarted] = useState(autoStart)
  const askedDraft = useRef<string | null>(null)
  const start = () => {
    setStarted(true)
    if (openings.length === 0) {
      askOpenings()
    }
  }
  const autoStarted = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, on the mount that follows the idea press
  useEffect(() => {
    if (autoStart && !autoStarted.current && openings.length === 0) {
      autoStarted.current = true
      askOpenings()
    }
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: the guard above makes each call run once per idea or opening
  useEffect(() => {
    const signature = `${idea?.id}|${opening}`
    if (
      started &&
      idea &&
      opening &&
      variants.length === 0 &&
      askedDraft.current !== signature
    ) {
      askedDraft.current = signature
      askDraft()
    }
  }, [started, idea, opening, variants.length])
  const waitsForPress =
    !started && idea && (openings.length === 0 || variants.length === 0)

  const rewrite = () =>
    askDraft(
      variants.map((variant) => variant.text).slice(-PREVIOUS_VERSIONS_USED),
    )
  const editActive = (mode: "shorten" | "tone") => {
    if (active) {
      const { provider, text } = active
      editRequest.ask(
        {
          mode,
          providers: [provider],
          text,
          tone: mode === "tone" ? "playful" : undefined,
        },
        (result) => {
          const current = latest.current.variants.find(
            (variant) => variant.provider === provider,
          )
          // Only if that page's words are still the ones that were sent.
          if (current?.text === text) {
            dispatch({ provider, text: result.text, type: "editVariant" })
          }
        },
      )
    }
  }

  const failure = openingsRequest.error ?? draftRequest.error
  const retry = () => {
    if (openings.length === 0) {
      askOpenings(true)
      return
    }
    askDraft(undefined, true)
  }
  const busy = draftRequest.isPending || editRequest.isPending
  const loadingOpenings = openingsRequest.isPending
  const loadingDraft = draftRequest.isPending && variants.length === 0

  return (
    <GuidedScreen
      footer={
        <Button
          disabled={variants.length === 0 || busy}
          onClick={onNext}
          type="button"
        >
          {t("socialPostsAi.guided.step2.next")}
        </Button>
      }
      header={header}
    >
      <GuidedTitle title={t("socialPostsAi.guided.step2.title")} />
      {waitsForPress ? (
        <AiChip icon onClick={start}>
          {t("socialPostsAi.guided.step2.start")}
        </AiChip>
      ) : null}
      {loadingOpenings ? (
        <div aria-busy className="space-y-2">
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-14 w-full rounded-xl" />
        </div>
      ) : (
        openings.map((line) => (
          <ChoiceCard
            key={line}
            onSelect={() => {
              setStarted(true)
              dispatch({ opening: line, type: "pickOpening" })
            }}
            selected={line === opening}
            title={line}
          />
        ))
      )}
      {failure ? (
        <p
          className="flex flex-wrap items-center gap-2 text-destructive text-sm"
          role="alert"
        >
          {errorMessage(errorCodeOf(failure))}
          <Button onClick={retry} size="sm" type="button" variant="outline">
            {t("composer.retry")}
          </Button>
        </p>
      ) : null}
      {loadingDraft ? (
        <Skeleton aria-busy className="h-40 w-full rounded-xl" />
      ) : null}
      {active ? (
        <>
          <GroupLabel>{t("socialPostsAi.guided.step2.perPage")}</GroupLabel>
          <VariantTabs
            active={active.provider}
            onChange={setActiveProvider}
            scope="guided-write"
            variants={variants}
          />
          <div
            aria-labelledby={segmentTabId("guided-write", active.provider)}
            className="rounded-xl border bg-card px-3.5 py-3"
            id={segmentPanelId("guided-write")}
            role="tabpanel"
          >
            {editing ? (
              <Textarea
                aria-label={t("socialPostsAi.guided.step2.edit")}
                className="min-h-32 text-sm"
                maxLength={MAX_AI_INPUT_CHARS}
                onChange={(event) =>
                  dispatch({
                    provider: active.provider,
                    text: event.target.value,
                    type: "editVariant",
                  })
                }
                value={active.text}
              />
            ) : (
              <GapText
                disabled={busy}
                onFill={setFillName}
                text={active.text}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <AiChip disabled={busy} onClick={rewrite}>
              {t("socialPostsAi.guided.step2.rewrite")}
            </AiChip>
            <AiChip disabled={busy} onClick={() => editActive("shorten")}>
              {t("socialPostsAi.guided.step2.shorter")}
            </AiChip>
            <AiChip disabled={busy} onClick={() => editActive("tone")}>
              {t("socialPostsAi.guided.step2.funnier")}
            </AiChip>
            <SelfServeButton
              className="flex-none"
              onClick={() => setEditing((value) => !value)}
            >
              {editing
                ? t("socialPostsAi.guided.step2.doneEditing")
                : t("socialPostsAi.guided.step2.edit")}
            </SelfServeButton>
          </div>
          {editRequest.error ? (
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(errorCodeOf(editRequest.error))}
            </p>
          ) : null}
        </>
      ) : null}
      <FillFactDialog
        name={fillName}
        onApply={(name, value) => {
          dispatch({ name, type: "fillFact", value })
          setFillName(null)
        }}
        onClose={() => setFillName(null)}
      />
    </GuidedScreen>
  )
}
