"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type FormEvent, useEffect, useRef, useState } from "react"
import { AdminOnly } from "@/components/admin-only"
import { MessageBubble } from "@/features/messages/components/message-bubble"
import { orpc } from "@/lib/orpc/query"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import {
  MAX_TEST_MESSAGE_LENGTH,
  type TestReplyResource,
} from "../schema/test-message"

type AgentTestChatProps = {
  workspaceId: string
  inboxId: string
  canManage: boolean
  onAddBusinessInfo: () => void
}

type ChatMessage = {
  id: number
  from: "agent" | "customer"
  text: string
}

const STARTER_KEYS = [
  "metaBusinessAgent.testChat.starterHours",
  "metaBusinessAgent.testChat.starterReturns",
] as const

const AGENT_SURFACE = "rounded-xl bg-secondary px-4 py-3"
const CUSTOMER_SURFACE =
  "rounded-xl bg-primary px-4 py-3 text-primary-foreground"

const TypingDots = () => (
  <MessageBubble variant="left">
    <div className={`flex min-h-11 items-center gap-1 ${AGENT_SURFACE}`}>
      <span
        aria-hidden
        className="size-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]"
      />
      <span
        aria-hidden
        className="size-2 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]"
      />
      <span
        aria-hidden
        className="size-2 animate-bounce rounded-full bg-muted-foreground"
      />
    </div>
  </MessageBubble>
)

export function AgentTestChat({
  workspaceId,
  inboxId,
  canManage,
  onAddBusinessInfo,
}: AgentTestChatProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [lastReply, setLastReply] = useState<TestReplyResource | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const nextId = useRef(0)
  const endRef = useRef<HTMLDivElement>(null)

  const send = useMutation(
    orpc.metaBusinessAgentAPIs.sendTestMessage.mutationOptions({
      onSuccess: (reply) => {
        setConversationId(reply.conversationId)
        setLastReply(reply)
        if (reply.reply) {
          setMessages((previous) => [
            ...previous,
            { id: nextId.current++, from: "agent", text: reply.reply },
          ])
        }
      },
      onError: (failure) => setError(errorMessage(failure)),
    }),
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a message or the typing dots appear
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" })
  }, [messages.length, send.isPending])

  const submit = (text: string) => {
    const message = text.trim()
    if (!message || send.isPending || !canManage) {
      return
    }
    setError(null)
    setLastReply(null)
    setDraft("")
    setMessages((previous) => [
      ...previous,
      { id: nextId.current++, from: "customer", text: message },
    ])
    send.mutate({
      workspaceId,
      inboxId,
      message,
      ...(conversationId ? { conversationId } : {}),
    })
  }

  const startNewChat = () => {
    setMessages([])
    setConversationId(null)
    setLastReply(null)
    setError(null)
    setDraft("")
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit(draft)
  }

  const adminTooltip = t("metaBusinessAgent.adminOnly")
  const quickReplies = lastReply?.quickReplies ?? []
  const suggestions =
    messages.length === 0 ? STARTER_KEYS.map((key) => t(key)) : quickReplies

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("metaBusinessAgent.testChat.title")}</CardTitle>
        <CardDescription>
          {t("metaBusinessAgent.testChat.description")}
        </CardDescription>
        <CardAction>
          <Button
            disabled={send.isPending}
            onClick={startNewChat}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.testChat.newChat")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex h-[440px] flex-col gap-3 overflow-y-auto">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            variant={message.from === "agent" ? "left" : "right"}
          >
            <div
              className={
                message.from === "agent" ? AGENT_SURFACE : CUSTOMER_SURFACE
              }
            >
              <p className="whitespace-pre-line text-sm">{message.text}</p>
            </div>
          </MessageBubble>
        ))}
        {send.isPending ? <TypingDots /> : null}
        {lastReply?.handoverReason ? (
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>
              <p>
                {lastReply.handoverReason === "missingInformation" ? (
                  <>
                    {t("metaBusinessAgent.testChat.handoverMissing")}{" "}
                    <Button
                      className="h-auto p-0"
                      onClick={onAddBusinessInfo}
                      type="button"
                      variant="link"
                    >
                      {t("metaBusinessAgent.testChat.addBusinessInfo")}
                    </Button>
                  </>
                ) : (
                  t("metaBusinessAgent.testChat.handoverOther")
                )}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        {lastReply && !lastReply.reply && lastReply.noReplyReason ? (
          <p className="text-muted-foreground text-sm">
            {t("metaBusinessAgent.testChat.noReply", {
              reason: lastReply.noReplyReason,
            })}
          </p>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {suggestions.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <Button
                className="rounded-full"
                disabled={send.isPending || !canManage}
                key={suggestion}
                onClick={() => submit(suggestion)}
                size="sm"
                type="button"
                variant="outline"
              >
                {suggestion}
              </Button>
            ))}
          </div>
        ) : null}
        <div ref={endRef} />
      </CardContent>
      <CardFooter>
        <form className="flex w-full items-center gap-2" onSubmit={onSubmit}>
          <AdminOnly isDisabled={!canManage} tooltip={adminTooltip}>
            <Input
              aria-label={t("metaBusinessAgent.testChat.inputLabel")}
              disabled={send.isPending || !canManage}
              maxLength={MAX_TEST_MESSAGE_LENGTH}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t("metaBusinessAgent.testChat.placeholder")}
              value={draft}
            />
          </AdminOnly>
          <Button
            disabled={send.isPending || !canManage || !draft.trim()}
            type="submit"
          >
            {send.isPending ? (
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
            ) : null}
            {t("actions.send")}
          </Button>
        </form>
      </CardFooter>
    </Card>
  )
}
