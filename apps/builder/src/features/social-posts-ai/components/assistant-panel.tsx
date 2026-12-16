"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import {
  ASSISTANT_MAX_CHARS,
  ASSISTANT_MAX_MESSAGES,
} from "@chatbotx.io/utils/post-assistant"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, SendIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useRef, useState } from "react"
import { errorCodeOf } from "@/features/social-posts/hooks/use-ai-assist-labels"
import { socialPostListQueryKeys } from "@/features/social-posts/lib/social-post-query-keys"
import { orpc } from "@/lib/orpc/query"
import { usePostsAiErrorMessage } from "../hooks/use-posts-ai-error-message"
import { isSettledFailure } from "../lib/client-error"
import { AiConnectLink } from "./ai-connect-link"

const CHANGED_MEANWHILE_CODE = "socialPostChangedMeanwhile"

type Proposal = {
  kind: "editText" | "schedule"
  scheduledAt?: string
  socialPostId: string
  text?: string
  updatedAt: string
}
type Turn =
  | { role: "user"; text: string }
  | {
      draftIds: string[]
      proposals: Proposal[]
      role: "assistant"
      text: string
    }

/**
 * One proposal of the assistant: nothing is changed until the seller presses
 * Apply, which updates the post only if it is unchanged since the proposal
 * (`onlyIfUnchangedSince`), so a newer edit is never overwritten.
 */
const ProposalCard = ({
  onLeave,
  proposal,
  workspaceId,
}: {
  onLeave: () => void
  proposal: Proposal
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.assistant")
  const format = useFormatter()
  const queryClient = useQueryClient()
  const apply = useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAPI.mutationOptions({
      onSuccess: async () => {
        await Promise.all(
          socialPostListQueryKeys().map((queryKey) =>
            queryClient.invalidateQueries({ queryKey }),
          ),
        )
      },
    }),
  )
  const changed = errorCodeOf(apply.error) === CHANGED_MEANWHILE_CODE
  const errorMessage = usePostsAiErrorMessage()

  return (
    <div className="space-y-2 rounded-lg border bg-card p-2 text-sm">
      <p className="font-medium">
        {proposal.kind === "schedule" && proposal.scheduledAt
          ? t("proposeSchedule", {
              time: format.dateTime(new Date(proposal.scheduledAt), {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })
          : t("proposeText")}
      </p>
      {proposal.kind === "editText" && proposal.text ? (
        <p className="whitespace-pre-wrap text-muted-foreground">
          {proposal.text}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={apply.isPending || apply.isSuccess}
          onClick={() =>
            apply.mutate({
              id: proposal.socialPostId,
              onlyIfUnchangedSince: proposal.updatedAt,
              ...(proposal.kind === "schedule"
                ? { scheduledAt: proposal.scheduledAt }
                : { text: proposal.text }),
              workspaceId,
            })
          }
          size="sm"
          type="button"
        >
          {apply.isPending ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : null}
          {apply.isSuccess ? t("applied") : t("apply")}
        </Button>
        <Link
          className="text-primary text-xs underline-offset-2 hover:underline"
          href={`/space/${workspaceId}/posts/${proposal.socialPostId}/edit`}
          onClick={onLeave}
        >
          {t("openPost")}
        </Link>
      </div>
      {apply.isError ? (
        <p className="text-destructive text-xs" role="alert">
          {changed
            ? t("changedMeanwhile")
            : errorMessage(errorCodeOf(apply.error))}
        </p>
      ) : null}
    </div>
  )
}

const NO_MESSAGES_CODE = "postMessageQuotaExceeded"

/** The latest turns the API takes: at most so many, and so many characters in all. The new question always goes. */
const latestMessages = (turns: readonly Turn[]) => {
  const messages: { role: Turn["role"]; text: string }[] = []
  let chars = 0
  for (const { role, text } of turns.slice(-ASSISTANT_MAX_MESSAGES).reverse()) {
    chars += text.length
    if (messages.length > 0 && chars > ASSISTANT_MAX_CHARS) {
      break
    }
    messages.unshift({ role, text })
  }
  return messages
}

/**
 * The posts assistant: a conversation kept on this screen only (nothing is
 * stored). Opening it asks nothing; each send is one paid answer. It may save
 * drafts (shown as links) and suggest changes the seller applies.
 */
export const AssistantPanel = ({
  onOpenChange,
  open,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}) => {
  const t = useTranslations("socialPostsAi.assistant")
  const errorMessage = usePostsAiErrorMessage()
  const queryClient = useQueryClient()
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState("")
  // One key per question, kept while the same question is retried.
  const attempt = useRef<{ key: string; signature: string } | null>(null)
  const ask = useMutation(
    orpc.socialPostsAiAPIs.privateAssistantAPI.mutationOptions({
      // The unanswered question goes back to the box. When no answer arrived,
      // sending it again unchanged keeps its key, so it is never answered (or a
      // draft saved) twice.
      onError: (error, variables) => {
        if (isSettledFailure(error)) {
          attempt.current = null
        }
        setTurns((current) => current.slice(0, -1))
        setDraft(variables.messages.at(-1)?.text ?? "")
      },
      onSuccess: async (result) => {
        attempt.current = null
        setTurns((current) => [
          ...current,
          {
            draftIds: result.draftIds,
            proposals: result.proposals,
            role: "assistant",
            text: result.reply,
          },
        ])
        if (result.draftIds.length > 0) {
          await Promise.all(
            socialPostListQueryKeys().map((queryKey) =>
              queryClient.invalidateQueries({ queryKey }),
            ),
          )
        }
      },
    }),
  )
  // The panel lives in the Posts layout: a link to another Posts page would
  // leave it open over that page. The conversation is kept.
  const close = () => onOpenChange(false)
  const send = () => {
    const text = draft.trim()
    if (!text || ask.isPending) {
      return
    }
    const next: Turn[] = [...turns, { role: "user", text }]
    const messages = latestMessages(next)
    const signature = JSON.stringify(messages)
    if (attempt.current?.signature !== signature) {
      attempt.current = { key: crypto.randomUUID(), signature }
    }
    setTurns(next)
    setDraft("")
    ask.mutate({
      idempotencyKey: attempt.current.key,
      messages,
      workspaceId,
    })
  }

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("description")}</SheetDescription>
        </SheetHeader>
        <ol className="flex-1 space-y-3 overflow-y-auto px-4 py-2">
          {turns.map((turn, index) => (
            <li
              className={
                turn.role === "user"
                  ? "ml-8 rounded-lg bg-primary/10 px-3 py-2 text-sm"
                  : "mr-8 space-y-2 text-sm"
              }
              // Turns are only ever appended.
              key={`${turn.role}-${index.toString()}`}
            >
              <p className="whitespace-pre-wrap">{turn.text}</p>
              {turn.role === "assistant"
                ? turn.draftIds.map((id) => (
                    <Link
                      className="block text-primary underline-offset-2 hover:underline"
                      href={`/space/${workspaceId}/posts/${id}/edit`}
                      key={id}
                      onClick={close}
                    >
                      {t("openDraft")}
                    </Link>
                  ))
                : null}
              {turn.role === "assistant"
                ? turn.proposals.map((proposal) => (
                    <ProposalCard
                      key={`${proposal.socialPostId}-${proposal.kind}`}
                      onLeave={close}
                      proposal={proposal}
                      workspaceId={workspaceId}
                    />
                  ))
                : null}
            </li>
          ))}
          {ask.isPending ? (
            <li className="flex items-center gap-2 text-muted-foreground text-sm">
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              {t("thinking")}
            </li>
          ) : null}
        </ol>
        {ask.isError ? (
          <p
            className="flex flex-wrap items-center gap-2 px-4 text-destructive text-sm"
            role="alert"
          >
            {errorCodeOf(ask.error) === NO_MESSAGES_CODE
              ? t("noMessages")
              : errorMessage(errorCodeOf(ask.error))}
            <AiConnectLink
              code={errorCodeOf(ask.error)}
              onClick={close}
              workspaceId={workspaceId}
            />
            <Button
              disabled={!draft.trim()}
              onClick={send}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("retry")}
            </Button>
          </p>
        ) : null}
        <form
          className="flex items-end gap-2 border-t p-4"
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          <Textarea
            aria-label={t("inputLabel")}
            className="max-h-40 min-h-11 flex-1 resize-none py-2.5"
            disabled={ask.isPending}
            maxLength={ASSISTANT_MAX_CHARS}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            }}
            placeholder={t("placeholder")}
            rows={1}
            value={draft}
          />
          <Button
            aria-label={t("send")}
            className="size-11"
            disabled={ask.isPending || !draft.trim()}
            size="icon"
            type="submit"
          >
            <SendIcon aria-hidden />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  )
}
