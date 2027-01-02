"use client"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { MessageSquareQuote } from "lucide-react"
import { useTranslations } from "next-intl"
import { useContext, useRef, useState } from "react"
import { ChatStoreContext } from "@/features/chat/store/chat-store-provider"
import { client } from "@/lib/orpc/orpc"
import { intelligenceErrorKey } from "../lib/error-key"
export function EvidenceLinks({
  workspaceId,
  conversationId,
  analysisId,
  refs,
}: {
  workspaceId: string
  conversationId: string
  analysisId: string
  refs: string[]
}) {
  const t = useTranslations("conversationIntelligence")
  const store = useContext(ChatStoreContext)
  const sequence = useRef(0)
  const [preview, setPreview] = useState<{
    scope: string
    text: string | null
    messageId?: string
  } | null>(null)
  const scope = `${workspaceId}:${conversationId}:${analysisId}`
  const [busy, setBusy] = useState(false)
  const jump = async (messageId: string, nonce: number) => {
    const opened = await store
      ?.getState()
      .openEvidence({ workspaceId, conversationId, messageId, nonce })
    if (!opened && store?.getState().evidenceNonce === nonce) {
      setPreview({ scope, text: t("readError") })
    }
  }
  const open = async (referenceId: string) => {
    setBusy(true)
    const nonce = store?.getState().beginEvidence()
    const request = ++sequence.current
    setPreview(null)
    try {
      const result = await client.conversationIntelligenceAPI.getEvidence({
        workspaceId,
        id: conversationId,
        analysisId,
        referenceId,
      })
      if (
        request !== sequence.current ||
        store?.getState().evidenceNonce !== nonce
      ) {
        return
      }
      const same = store?.getState().activeConversationId === conversationId
      setPreview({
        scope,
        text: result.text ?? t("evidenceUnavailable"),
        messageId: store && !same ? result.messageId : undefined,
      })
      if (same && nonce !== undefined) {
        await jump(result.messageId, nonce)
      }
    } catch (error) {
      if (request === sequence.current) {
        setPreview({ scope, text: t(intelligenceErrorKey(error)) })
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mt-1">
      {/* Numbered like footnotes so two citations never read as one repeated link. */}
      <div className="flex flex-wrap items-center gap-1">
        {refs.map((ref, index) => (
          <Button
            aria-label={`${t("citedMessage")} ${index + 1}`}
            className="h-6 gap-1 rounded-full px-2 font-medium text-muted-foreground text-xs hover:border-primary/40 hover:text-primary [&_svg]:size-3"
            disabled={busy}
            key={ref}
            onClick={() => open(ref)}
            title={t("citedMessage")}
            type="button"
            variant="outline"
          >
            <MessageSquareQuote aria-hidden />
            {index + 1}
          </Button>
        ))}
      </div>
      {preview?.scope === scope && preview.messageId && (
        <Button
          className="mt-1"
          onClick={() => {
            if (store && preview.messageId) {
              jump(preview.messageId, store.getState().beginEvidence())
            }
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("openSource")}
        </Button>
      )}
      {preview?.scope === scope && preview.text && (
        <blockquote className="mt-1 rounded-md border-s-2 border-s-primary/40 bg-muted/50 px-2 py-1.5 text-muted-foreground text-xs">
          {preview.text}
        </blockquote>
      )}
    </div>
  )
}
