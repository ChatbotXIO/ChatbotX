"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useMutation } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { type Dispatch, useEffect, useRef, useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { TOUCH_HEIGHT } from "@/features/social-posts/lib/segment-styles"
import { orpc } from "@/lib/orpc/query"
import {
  type PostTextRequest,
  usePostTextCall,
} from "../../hooks/use-post-text-call"
import { useSignatures } from "../../hooks/use-signed-words"
import type {
  GuidedFlowAction,
  GuidedFlowState,
  GuidedVariant,
} from "../../lib/guided-flow-state"
import { MAX_AI_INPUT_CHARS, PREVIOUS_VERSIONS_USED } from "../../lib/limits"
import { MAX_INSTRUCTION_CHARS } from "../../schema/text"
import { AiChip } from "../ai-chip"
import { AiFailureAlert } from "../ai-failure-alert"
import { ChoiceCard } from "../choice-card"
import { FillFactDialog } from "../missing-facts"
import { SelfServeButton } from "../self-serve-button"
import { GapText } from "./gap-text"
import { GroupLabel, GuidedScreen, GuidedTitle } from "./guided-screen"
import { segmentPanelId, segmentTabId } from "./segment-tabs"
import { VariantTabs } from "./variant-tabs"

/** What one page edit asks the AI for; the page and its words are added by `editActive`. */
type ActiveEdit = Pick<PostTextRequest, "instruction" | "mode" | "tone">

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
  const { signNew, split } = useSignatures(workspaceId)
  const { idea, opening, openings, variants } = state
  const [activeProvider, setActiveProvider] = useState<
    GuidedVariant["provider"] | undefined
  >(variants[0]?.provider)
  const [editing, setEditing] = useState(false)
  const [fillName, setFillName] = useState<string | null>(null)
  // The seller changed the words of this draft (by hand, a filled gap or an AI
  // edit): another opening rewrites them, so it asks first.
  const [edited, setEdited] = useState(false)
  const [replacingWith, setReplacingWith] = useState<string | null>(null)
  const [request, setRequest] = useState("")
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
        if (variables.idea?.id === latest.current.idea?.id) {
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
          setEdited(false)
          dispatch({
            missingFacts: result.missingFacts,
            type: "setDraft",
            variants: result.variants.map((variant) => ({
              ...variant,
              text: signNew(variant.text),
            })),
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
        format: state.length ?? undefined,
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
  const pickOpening = (line: string) => {
    setStarted(true)
    setEdited(false)
    dispatch({ opening: line, type: "pickOpening" })
  }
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
      variants
        .map((variant) => split(variant.text).words)
        .slice(-PREVIOUS_VERSIONS_USED),
    )
  /** One edit of the page shown: shorter, funnier, or the seller's own request. */
  const editActive = (edit: ActiveEdit, onDone?: () => void) => {
    if (active) {
      const { provider, text } = active
      // The AI edits the words; the signature is put back after them.
      const { sign, words } = split(text)
      editRequest.ask(
        { ...edit, providers: [provider], text: words },
        (result) => {
          const current = latest.current.variants.find(
            (variant) => variant.provider === provider,
          )
          // Only if that page's words are still the ones that were sent.
          if (current?.text === text) {
            setEdited(true)
            dispatch({
              provider,
              text: sign(result.text),
              type: "editVariant",
            })
            onDone?.()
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
              if (line === opening) {
                return
              }
              if (edited && variants.length > 0) {
                setReplacingWith(line)
              } else {
                pickOpening(line)
              }
            }}
            selected={line === opening}
            title={line}
          />
        ))
      )}
      {failure ? (
        <AiFailureAlert
          error={failure}
          onRetry={retry}
          workspaceId={workspaceId}
        />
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
                // An answer on its way replaces these words.
                disabled={busy}
                maxLength={MAX_AI_INPUT_CHARS}
                onChange={(event) => {
                  setEdited(true)
                  dispatch({
                    provider: active.provider,
                    text: event.target.value,
                    type: "editVariant",
                  })
                }}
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
          <div className="flex flex-wrap items-center gap-2">
            <AiChip disabled={busy} icon onClick={rewrite}>
              {t("socialPostsAi.guided.step2.rewrite")}
            </AiChip>
            <AiChip
              disabled={busy}
              onClick={() => editActive({ mode: "shorten" })}
            >
              {t("socialPostsAi.guided.step2.shorter")}
            </AiChip>
            <AiChip
              disabled={busy}
              onClick={() => editActive({ mode: "tone", tone: "playful" })}
            >
              {t("socialPostsAi.guided.step2.funnier")}
            </AiChip>
            {/* Same size as the chips: the row reads as one line of choices. */}
            <SelfServeButton
              className={cn("flex-none", TOUCH_HEIGHT)}
              onClick={() => setEditing((value) => !value)}
            >
              {editing
                ? t("socialPostsAi.guided.step2.doneEditing")
                : t("socialPostsAi.guided.step2.edit")}
            </SelfServeButton>
            {/* On the same line as the edits when it fits, so the step needs no scrolling. */}
            <form
              className="flex min-w-64 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                editActive(
                  { instruction: request.trim(), mode: "rewrite" },
                  () => setRequest(""),
                )
              }}
            >
              <Input
                aria-label={t("socialPostsAi.guided.step2.askLabel")}
                className="min-w-0 flex-1"
                disabled={busy}
                maxLength={MAX_INSTRUCTION_CHARS}
                onChange={(event) => setRequest(event.target.value)}
                placeholder={t("socialPostsAi.guided.step2.askPlaceholder")}
                value={request}
              />
              <Button
                disabled={busy || request.trim() === ""}
                size="sm"
                type="submit"
                variant="outline"
              >
                {t("socialPostsAi.guided.step2.ask")}
              </Button>
            </form>
          </div>
          {editRequest.error ? (
            <AiFailureAlert
              error={editRequest.error}
              workspaceId={workspaceId}
            />
          ) : null}
        </>
      ) : null}
      <FillFactDialog
        name={fillName}
        onApply={(name, value) => {
          setEdited(true)
          dispatch({ name, type: "fillFact", value })
          setFillName(null)
        }}
        onClose={() => setFillName(null)}
      />
      <ConfirmDialog
        confirmLabel={t("socialPostsAi.guided.step2.replaceConfirm")}
        description={t("socialPostsAi.guided.step2.replaceDescription")}
        onConfirm={() => {
          if (replacingWith !== null) {
            pickOpening(replacingWith)
          }
          setReplacingWith(null)
        }}
        onOpenChange={(open) => {
          if (!open) {
            setReplacingWith(null)
          }
        }}
        open={replacingWith !== null}
        title={t("socialPostsAi.guided.step2.replaceTitle")}
      />
    </GuidedScreen>
  )
}
