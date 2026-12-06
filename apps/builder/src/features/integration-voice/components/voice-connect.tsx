"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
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
import { AudioCodesConnectForm } from "./audiocodes-connect-form"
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
  const [provider, setProvider] = useState<"twilio" | "audiocodes">("twilio")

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
            {provider === "twilio"
              ? t("channels.voice.credentialsHelp")
              : t("channels.voice.audioCodesHelp")}
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <AlertDescription>
            {t("channels.voice.defaultReplyNote")}
          </AlertDescription>
        </Alert>
        <fieldset className="flex items-center gap-2">
          <legend className="sr-only">
            {t("channels.voice.providerLabel")}
          </legend>
          {(["twilio", "audiocodes"] as const).map((value) => (
            <Button
              aria-pressed={provider === value}
              key={value}
              onClick={() => {
                setProvider(value)
                setFormKey((key) => key + 1)
              }}
              size="sm"
              type="button"
              variant={provider === value ? "default" : "outline"}
            >
              {value === "twilio"
                ? t("channels.voice.providerTwilio")
                : t("channels.voice.providerAudioCodes")}
            </Button>
          ))}
        </fieldset>
        {provider === "twilio" ? (
          <TwilioConnectForm
            key={`twilio-${formKey}`}
            onDone={onDone}
            workspaceId={workspaceId}
          />
        ) : (
          <AudioCodesConnectForm
            key={`audiocodes-${formKey}`}
            onDone={onDone}
            workspaceId={workspaceId}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
