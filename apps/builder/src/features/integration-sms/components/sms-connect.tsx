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
import { TwilioSmsConnectForm } from "./twilio-sms-connect-form"

/** The SMS connect screen (Twilio): a dialog, opened from settings or the create-channel picker. */
export function SmsConnect({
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
    router.push(`/space/${workspaceId}/settings/channels/sms`)
    router.refresh()
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      {children && <DialogTrigger render={children} />}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("actions.addFeature", {
              feature: t("channels.sms.twilioLabel"),
            })}
          </DialogTitle>
          <DialogDescription>
            {t("channels.sms.credentialsHelp")}
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <AlertDescription>{t("channels.sms.consentNote")}</AlertDescription>
        </Alert>
        <TwilioSmsConnectForm
          key={formKey}
          onDone={onDone}
          workspaceId={workspaceId}
        />
      </DialogContent>
    </Dialog>
  )
}
