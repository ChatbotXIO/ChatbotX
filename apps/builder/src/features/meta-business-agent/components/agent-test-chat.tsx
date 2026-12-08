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
import { ConfirmDialog } from "@/components/confirm-dialog"
import { MessageBubble } from "@/features/messages/components/message-bubble"
import { orpc } from "@/lib/orpc/query"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import type { ReplyTiming } from "../lib/match-test-turns"
import { noReplyCopy } from "../lib/no-reply-reasons"
import {
  MAX_TEST_MESSAGE_LENGTH,
  type TestReplyResource,
} from "../schema/test-message"
import { TestSteps } from "./test-steps"
import { TestUiComponentPreview } from "./test-ui-component-preview"

/** The card the panel scrolls to when the checklist points at the test chat. */
export const TEST_CHAT_ID = "mba-test-chat"

type AgentTestChatProps = {
  workspaceId: string
  inboxId: string
  canManage: boolean
  onAddBusinessInfo: () => void
  /** Opens the FAQs: the next step when the agent had no answer. */
  onAddFaq: () => void
  /** Called after each successful test reply. */
  onReplyReceived: () => void
}

type CustomerChatMessage = {
  id: number
  from: "customer"
  text: string
}

type AgentChatMessage = {
  id: number
  from: "agent"
  text: string
  /** Client times (ms) the message was sent and its reply arrived: test turns are matched to replies by time. */
  sentAtMs: number
  receivedAtMs: number
  reply: TestReplyResource
}

type ChatMessage = CustomerChatMessage | AgentChatMessage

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

type AgentReplyProps = {
  message: AgentChatMessage
  workspaceId: string
  inboxId: string
  canManage: boolean
  isLatestReply: boolean
  replies: readonly ReplyTiming[]
  onStartNewChat: () => void
  onAddFaq: () => void
}

/** What to do when the agent had no answer: teach it one. */
function AddFaqHint({ onAddFaq }: { onAddFaq: () => void }) {
  const t = useTranslations()
  return (
    <>
      {t("metaBusinessAgent.testChat.addFaqHint")}{" "}
      <Button
        className="h-auto p-0"
        onClick={onAddFaq}
        type="button"
        variant="link"
      >
        {t("metaBusinessAgent.actions.addFaqs")}
      </Button>
    </>
  )
}

function AgentReply({
  message,
  workspaceId,
  inboxId,
  canManage,
  isLatestReply,
  replies,
  onStartNewChat,
  onAddFaq,
}: AgentReplyProps) {
  const t = useTranslations()
  const { reply } = message
  const noReply = reply.noReplyReason ? noReplyCopy(reply.noReplyReason) : null
  return (
    <div className="flex flex-col gap-2">
      {message.text ? (
        <MessageBubble variant="left">
          <div className={AGENT_SURFACE}>
            <p className="whitespace-pre-line text-sm">{message.text}</p>
          </div>
        </MessageBubble>
      ) : null}
      {reply.uiComponents.map((component, index) => (
        <TestUiComponentPreview
          component={component}
          // biome-ignore lint/suspicious/noArrayIndexKey: static list of one reply
          key={index}
        />
      ))}
      {reply.productVariantIds.length > 0 ? (
        <ul className="text-muted-foreground text-xs">
          {reply.productVariantIds.map((variantId) => (
            <li key={variantId}>
              {t("metaBusinessAgent.testChat.components.product")}
            </li>
          ))}
        </ul>
      ) : null}
      {noReply ? (
        <p className="text-muted-foreground text-sm">
          <span className="font-medium">
            {t("metaBusinessAgent.testChat.noReplyReasons.title")}
          </span>{" "}
          {t(noReply.messageKey)}{" "}
          {noReply.canStartNewChat ? (
            <Button
              className="h-auto p-0"
              onClick={onStartNewChat}
              type="button"
              variant="link"
            >
              {t("metaBusinessAgent.testChat.noReplyReasons.startNewChat")}
            </Button>
          ) : (
            <AddFaqHint onAddFaq={onAddFaq} />
          )}
        </p>
      ) : null}
      {canManage ? (
        <TestSteps
          conversationId={reply.conversationId}
          inboxId={inboxId}
          isLatestReply={isLatestReply}
          replies={replies}
          replyId={message.id}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}

export function AgentTestChat({
  workspaceId,
  inboxId,
  canManage,
  onAddBusinessInfo,
  onAddFaq,
  onReplyReceived,
}: AgentTestChatProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [lastReply, setLastReply] = useState<TestReplyResource | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [isConfirmingNewChat, setIsConfirmingNewChat] = useState(false)
  const nextId = useRef(0)
  const endRef = useRef<HTMLDivElement>(null)
  // One message is in flight at a time: its send time is the start of its turn window.
  const sentAtMs = useRef(Date.now())

  const send = useMutation(
    orpc.metaBusinessAgentAPIs.sendTestMessage.mutationOptions({
      onSuccess: (reply) => {
        setConversationId(reply.conversationId)
        setLastReply(reply)
        setMessages((previous) => [
          ...previous,
          {
            id: nextId.current++,
            from: "agent",
            text: reply.reply,
            sentAtMs: sentAtMs.current,
            receivedAtMs: Date.now(),
            reply,
          },
        ])
        onReplyReceived()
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
    sentAtMs.current = Date.now()
    send.mutate({
      workspaceId,
      inboxId,
      message,
      ...(conversationId ? { conversationId } : {}),
    })
  }

  const startNewChat = () => {
    setIsConfirmingNewChat(false)
    setMessages([])
    setConversationId(null)
    setLastReply(null)
    setError(null)
    setDraft("")
  }

  // Clearing a chat loses it for good, so a chat with messages asks first.
  const requestNewChat = () => {
    if (messages.length === 0) {
      startNewChat()
      return
    }
    setIsConfirmingNewChat(true)
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    submit(draft)
  }

  const agentMessages = messages.filter(
    (message): message is AgentChatMessage => message.from === "agent",
  )
  const replyTimings = agentMessages.map((message) => ({
    replyId: message.id,
    sentAtMs: message.sentAtMs,
    receivedAtMs: message.receivedAtMs,
    repliedAtMs: message.reply.repliedAt?.getTime() ?? null,
  }))
  const latestReplyId = agentMessages.at(-1)?.id
  const adminTooltip = t("metaBusinessAgent.adminOnly")
  const quickReplies = lastReply?.quickReplies ?? []
  const suggestions =
    messages.length === 0 ? STARTER_KEYS.map((key) => t(key)) : quickReplies

  return (
    <Card id={TEST_CHAT_ID}>
      <CardHeader>
        <CardTitle>{t("metaBusinessAgent.testChat.title")}</CardTitle>
        <CardDescription>
          {t("metaBusinessAgent.testChat.description")}
        </CardDescription>
        <CardAction>
          <Button
            disabled={send.isPending}
            onClick={requestNewChat}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.testChat.newChat")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex h-[440px] flex-col gap-3 overflow-y-auto">
        {messages.map((message) =>
          message.from === "agent" ? (
            <AgentReply
              canManage={canManage}
              inboxId={inboxId}
              isLatestReply={message.id === latestReplyId}
              key={message.id}
              message={message}
              onAddFaq={onAddFaq}
              onStartNewChat={requestNewChat}
              replies={replyTimings}
              workspaceId={workspaceId}
            />
          ) : (
            <MessageBubble key={message.id} variant="right">
              <div className={CUSTOMER_SURFACE}>
                <p className="whitespace-pre-line text-sm">{message.text}</p>
              </div>
            </MessageBubble>
          ),
        )}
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
                  <>
                    {t("metaBusinessAgent.testChat.handoverOther")}{" "}
                    <AddFaqHint onAddFaq={onAddFaq} />
                  </>
                )}
              </p>
            </AlertDescription>
          </Alert>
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
        {canManage ? (
          <form className="flex w-full items-center gap-2" onSubmit={onSubmit}>
            <Input
              aria-label={t("metaBusinessAgent.testChat.inputLabel")}
              disabled={send.isPending}
              maxLength={MAX_TEST_MESSAGE_LENGTH}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t("metaBusinessAgent.testChat.placeholder")}
              value={draft}
            />
            <Button disabled={send.isPending || !draft.trim()} type="submit">
              {send.isPending ? (
                <Loader2Icon aria-hidden className="size-4 animate-spin" />
              ) : null}
              {t("actions.send")}
            </Button>
          </form>
        ) : (
          <p className="text-muted-foreground text-sm">{adminTooltip}</p>
        )}
      </CardFooter>
      <ConfirmDialog
        confirmLabel={t("metaBusinessAgent.testChat.newChatConfirm.confirm")}
        description={t("metaBusinessAgent.testChat.newChatConfirm.description")}
        onConfirm={startNewChat}
        onOpenChange={setIsConfirmingNewChat}
        open={isConfirmingNewChat}
        title={t("metaBusinessAgent.testChat.newChatConfirm.title")}
      />
    </Card>
  )
}
