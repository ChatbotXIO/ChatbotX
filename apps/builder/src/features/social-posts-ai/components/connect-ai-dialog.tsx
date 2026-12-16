"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useCanManageWorkspaceSettings } from "@/features/workspaces/provider/workspace-settings-access-provider"
import { useAiChoices } from "../hooks/use-ai-choices"
import { aiSettingsPath } from "../lib/integrations-path"

/**
 * What an AI button opens while no AI that writes is connected: what is missing
 * and the way to the AI settings. A member who cannot connect one is told
 * who can.
 */
export const ConnectAiDialog = ({
  onOpenChange,
  open,
  workspaceId,
}: {
  onOpenChange: (open: boolean) => void
  open: boolean
  workspaceId: string
}) => {
  const t = useTranslations()
  const canConnect = useCanManageWorkspaceSettings()
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("socialPostsAi.guided.noAi.title")}</DialogTitle>
          <DialogDescription>
            {canConnect
              ? t("composer.aiErrors.notConnected")
              : t("socialPostsAi.aiInUse.adminOnly")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("actions.cancel")}
          </Button>
          {canConnect ? (
            <Link
              className={buttonVariants()}
              href={aiSettingsPath(workspaceId)}
              // The assistant's dialog lives in the Posts layout, which stays
              // mounted on the AI settings page.
              onClick={() => onOpenChange(false)}
            >
              {t("socialPostsAi.prompt.connectAi")}
            </Link>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * AI buttons that stay visible without an AI: `run` does the action, or opens
 * the dialog when none that writes is connected. `isReady` once that is known.
 */
export const useConnectAiGate = (workspaceId: string) => {
  const choices = useAiChoices(workspaceId)
  const [open, setOpen] = useState(false)
  return {
    dialog: (
      <ConnectAiDialog
        onOpenChange={setOpen}
        open={open}
        workspaceId={workspaceId}
      />
    ),
    isReady: choices.data !== undefined,
    run: (action: () => void) =>
      choices.data?.write.current ? action() : setOpen(true),
  }
}
