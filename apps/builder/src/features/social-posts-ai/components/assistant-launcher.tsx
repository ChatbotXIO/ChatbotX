"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { SparklesIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { PANCAKE_ROOT_SELECTOR } from "@/components/support-chat-script"
import { useAiStatus } from "../hooks/use-ai-status"
import { AssistantPanel } from "./assistant-panel"
import { ConnectAiDialog } from "./connect-ai-dialog"

/**
 * The assistant button of every Posts page, floating at the bottom corner,
 * always above the support chat bubble (60 px high, 20 px from the bottom)
 * that production shows there, and above a page's sticky action bar. Without an AI
 * that writes it says how to connect one; opening the panel asks nothing.
 */
export const AssistantLauncher = ({ workspaceId }: { workspaceId: string }) => {
  const t = useTranslations("socialPostsAi.assistant")
  const status = useAiStatus(workspaceId)
  const [open, setOpen] = useState(false)
  if (!status.data) {
    return null
  }
  const { canWrite } = status.data.ai
  return (
    <>
      <Button
        className="fixed right-6 bottom-24 z-40 rounded-full shadow-lg"
        onClick={() => setOpen(true)}
        type="button"
      >
        <SparklesIcon aria-hidden />
        {t("title")}
      </Button>
      {/* The bubble would cover the panel's send button. */}
      {open ? (
        <style>{`${PANCAKE_ROOT_SELECTOR}{display:none !important}`}</style>
      ) : null}
      {canWrite ? (
        <AssistantPanel
          onOpenChange={setOpen}
          open={open}
          workspaceId={workspaceId}
        />
      ) : (
        <ConnectAiDialog
          onOpenChange={setOpen}
          open={open}
          workspaceId={workspaceId}
        />
      )}
    </>
  )
}
