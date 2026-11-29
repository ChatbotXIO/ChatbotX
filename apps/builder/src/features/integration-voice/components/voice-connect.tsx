"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactElement } from "react"
import { useState } from "react"
import { TwilioConnectForm } from "./twilio-connect-form"

/** The Voice connect screen (Twilio): a dialog, opened from settings or the create-channel picker. */
export function VoiceConnect({
  workspaceId,
  children,
  autoOpen = false,
}: {
  workspaceId: string
  children?: ReactElement
  autoOpen?: boolean
}) {
  const t = useTranslations()
  const router = useRouter()
  const [open, setOpen] = useState(autoOpen)
  // Remount the form on every open so no credential lingers between opens.
  const [formKey, setFormKey] = useState(0)

  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setFormKey((key) => key + 1)
    }
  }

  const onDone = () => {
    setOpen(false)
    router.push(`/space/${workspaceId}/settings/channels/voice`)
    router.refresh()
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {children && <DialogTrigger render={children} />}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("actions.addFeature", { feature: t("fields.voice.label") })}
          </DialogTitle>
          <DialogDescription>
            {t("channels.voice.credentialsHelp")}
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <AlertDescription>
            {t("channels.voice.defaultReplyNote")}
          </AlertDescription>
        </Alert>
        <TwilioConnectForm
          key={formKey}
          onDone={onDone}
          workspaceId={workspaceId}
        />
      </DialogContent>
    </Dialog>
  )
}
