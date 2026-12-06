"use client"

import { CheckboxGroupField } from "@chatbotx.io/ui/components/form/checkbox-group-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { ORPCError } from "@orpc/client"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useState, useTransition } from "react"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { clientErrorHandler } from "@/lib/errors/client-handler"
import { client } from "@/lib/orpc/orpc"
import { connectTwilioAction } from "../actions/connect-twilio.action"
import { connectTwilioRequest } from "../schema/request"
import type {
  TwilioNumberConnectResult,
  TwilioNumberResource,
} from "../schema/resource"

const statusKeyByResult = {
  connected: "channels.voice.status.connected",
  duplicated: "channels.voice.status.duplicated",
  failed: "channels.voice.status.failed",
} as const satisfies Record<TwilioNumberConnectResult["status"], string>

const reasonKeyByCode = {
  notFound: "channels.voice.reason.notFound",
  notVoiceCapable: "channels.voice.reason.notVoiceCapable",
  trunkAttached: "channels.voice.reason.trunkAttached",
  duplicated: "channels.voice.reason.duplicated",
  unknown: "channels.voice.reason.unknown",
} as const satisfies Record<
  NonNullable<TwilioNumberConnectResult["reason"]>,
  string
>

const statusVariantByResult = {
  connected: "default",
  duplicated: "secondary",
  failed: "destructive",
} as const satisfies Record<TwilioNumberConnectResult["status"], string>

/**
 * Twilio connect: Account SID + Auth Token → load the account's numbers →
 * pick → Connect. Shows one result row per picked number.
 */
export function TwilioConnectForm({
  workspaceId,
  onDone,
}: {
  workspaceId: string
  onDone: () => void
}) {
  const t = useTranslations()
  const invalidateInboxes = useInvalidateInboxes()
  const [numbers, setNumbers] = useState<TwilioNumberResource[] | null>(null)
  const [results, setResults] = useState<TwilioNumberConnectResult[] | null>(
    null,
  )
  const [isLoading, startLoading] = useTransition()

  const { form, handleSubmitWithAction } = useHookFormAction(
    connectTwilioAction.bind(null, workspaceId),
    zodResolver(connectTwilioRequest),
    {
      actionProps: {
        onSuccess: ({ data }) => {
          if (!data) {
            return
          }
          if (data.errorCode === "TWILIO_AUTH_FAILED") {
            toast.error(t("channels.voice.authFailed"))
            return
          }
          if (data.errorCode === "channelHidden") {
            toast.error(t("channels.voice.channelHidden"))
            return
          }
          invalidateInboxes()
          setResults(data.results)
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: { accountSid: "", authToken: "", numberSids: [] },
      },
    },
  )

  const [accountSid, authToken, numberSids] = useWatch({
    control: form.control,
    name: ["accountSid", "authToken", "numberSids"],
  })

  // A changed credential invalidates the loaded list and the selection, so a
  // list loaded with other credentials can never be submitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-runs on a credential change by design.
  useEffect(() => {
    setNumbers(null)
    form.setValue("numberSids", [])
  }, [accountSid, authToken, form])

  const loadNumbers = () => {
    startLoading(async () => {
      try {
        const response = await client.voice.listTwilioNumbers({
          workspaceId,
          accountSid: accountSid.trim(),
          authToken: authToken.trim(),
        })
        setNumbers(response.data)
      } catch (error) {
        if (error instanceof ORPCError && error.code === "TWILIO_AUTH_FAILED") {
          toast.error(t("channels.voice.authFailed"))
          return
        }
        await clientErrorHandler(error)
      }
    })
  }

  if (results) {
    return (
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-2">
          {results.map((result) => (
            <li
              className="flex items-center justify-between gap-2 text-sm"
              key={result.numberSid}
            >
              <span className="min-w-0 truncate">
                {result.phoneNumber ?? result.numberSid}
                {result.reason && result.reason !== "duplicated" && (
                  <span className="block text-muted-foreground text-xs">
                    {t(reasonKeyByCode[result.reason])}
                  </span>
                )}
              </span>
              <Badge variant={statusVariantByResult[result.status]}>
                {t(statusKeyByResult[result.status])}
              </Badge>
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button onClick={onDone} type="button">
            {t("channels.voice.done")}
          </Button>
        </div>
      </div>
    )
  }

  const credentialsFilled = Boolean(accountSid?.trim() && authToken?.trim())
  const selectedCount = numberSids?.length ?? 0

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <InputField
          autoComplete="off"
          label={t("channels.voice.accountSidLabel")}
          name="accountSid"
          required
        />
        <InputField
          autoComplete="off"
          label={t("channels.voice.authTokenLabel")}
          name="authToken"
          required
          type="password"
        />
        <div className="flex justify-end">
          <Button
            disabled={!credentialsFilled || isLoading}
            onClick={loadNumbers}
            type="button"
            variant="secondary"
          >
            {isLoading && <Loader2Icon className="animate-spin" />}
            {t("channels.voice.loadNumbers")}
          </Button>
        </div>

        {numbers && numbers.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("channels.voice.noNumbers")}
          </p>
        )}

        {numbers && numbers.length > 0 && (
          <CheckboxGroupField
            label={t("channels.voice.numbersLabel")}
            name="numberSids"
            options={numbers.map((number) => ({
              value: number.sid,
              label:
                number.friendlyName &&
                number.friendlyName !== number.phoneNumber
                  ? `${number.friendlyName} (${number.phoneNumber})`
                  : number.phoneNumber,
              disabled:
                Boolean(number.connectedInboxId) ||
                !number.voiceCapable ||
                Boolean(number.trunkSid),
              description: numberDescription(t, number),
            }))}
          />
        )}

        <div className="flex justify-end">
          <Button
            disabled={selectedCount === 0 || form.formState.isSubmitting}
            type="submit"
          >
            {form.formState.isSubmitting && (
              <Loader2Icon className="animate-spin" />
            )}
            {t("actions.connect")}
          </Button>
        </div>
      </form>
    </Form>
  )
}

function numberDescription(
  t: ReturnType<typeof useTranslations>,
  number: TwilioNumberResource,
): string | undefined {
  if (number.connectedInboxId) {
    return t("channels.voice.alreadyConnected")
  }
  if (!number.voiceCapable) {
    return t("channels.voice.notVoiceCapable")
  }
  if (number.trunkSid) {
    return t("channels.voice.trunkNotSupported")
  }
  if (number.inUseBy) {
    return t("channels.voice.inUseWarning", { url: number.inUseBy })
  }
  return
}
