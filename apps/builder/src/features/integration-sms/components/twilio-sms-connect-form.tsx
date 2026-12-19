"use client"

import { CheckboxGroupField } from "@chatbotx.io/ui/components/form/checkbox-group-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { ORPCError } from "@orpc/client"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2Icon, TriangleAlertIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { useEffect, useState, useTransition } from "react"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { clientErrorHandler } from "@/lib/errors/client-handler"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"
import { connectTwilioSmsAction } from "../actions/connect-twilio.action"
import { connectTwilioSmsRequest } from "../schema/request"
import type {
  SmsNumberConnectResultResource,
  TwilioSmsNumberResource,
} from "../schema/resource"

const statusKeyByResult = {
  connected: "channels.sms.status.connected",
  duplicated: "channels.sms.status.duplicated",
  failed: "channels.sms.status.failed",
} as const satisfies Record<SmsNumberConnectResultResource["status"], string>

const reasonKeyByCode = {
  notFound: "channels.sms.reason.notFound",
  notSmsCapable: "channels.sms.reason.notSmsCapable",
  inOtherService: "channels.sms.reason.inOtherService",
  duplicated: "channels.sms.reason.duplicated",
  unknown: "channels.sms.reason.unknown",
} as const satisfies Record<
  NonNullable<SmsNumberConnectResultResource["reason"]>,
  string
>

const statusVariantByResult = {
  connected: "default",
  duplicated: "secondary",
  failed: "destructive",
} as const satisfies Record<SmsNumberConnectResultResource["status"], string>

/**
 * Twilio connect: Account SID + Auth Token → load the account's numbers →
 * pick → Connect. Shows one result row per picked number.
 */
export function TwilioSmsConnectForm({
  workspaceId,
  onDone,
}: {
  workspaceId: string
  onDone: () => void
}) {
  const t = useTranslations()
  const invalidateInboxes = useInvalidateInboxes()
  const queryClient = useQueryClient()
  const [numbers, setNumbers] = useState<TwilioSmsNumberResource[] | null>(null)
  const [results, setResults] = useState<
    SmsNumberConnectResultResource[] | null
  >(null)
  const [isLoading, startLoading] = useTransition()

  const { form, handleSubmitWithAction } = useHookFormAction(
    connectTwilioSmsAction.bind(null, workspaceId),
    zodResolver(connectTwilioSmsRequest),
    {
      actionProps: {
        onSuccess: ({ data }) => {
          if (!data) {
            return
          }
          if (data.errorCode === "TWILIO_AUTH_FAILED") {
            toast.error(t("channels.sms.authFailed"))
            return
          }
          if (data.errorCode === "SMS_CONNECT_IN_PROGRESS") {
            toast.error(t("channels.sms.connectInProgress"))
            return
          }
          if (data.errorCode === "channelHidden") {
            toast.error(t("channels.sms.channelHidden"))
            return
          }
          invalidateInboxes()
          queryClient.invalidateQueries({ queryKey: orpc.sms.key() })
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
        const response = await client.sms.listTwilioNumbers({
          workspaceId,
          accountSid: accountSid.trim(),
          authToken: authToken.trim(),
        })
        setNumbers(response.data)
      } catch (error) {
        if (error instanceof ORPCError && error.code === "TWILIO_AUTH_FAILED") {
          toast.error(t("channels.sms.authFailed"))
          return
        }
        await clientErrorHandler(error)
      }
    })
  }

  if (results) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <ul className="flex min-w-0 flex-col gap-2">
          {results.map((result) => (
            <li
              className="flex items-start justify-between gap-2 text-sm"
              key={result.numberSid}
            >
              {/* Wraps, never `truncate`: a nowrap reason line widens the
                  dialog's grid column and pushes the content past its edge. */}
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                {result.phoneNumber ?? result.numberSid}
                {result.reason && result.reason !== "duplicated" && (
                  <span className="block text-muted-foreground text-xs">
                    {t(reasonKeyByCode[result.reason])}
                  </span>
                )}
              </span>
              <Badge
                className="shrink-0"
                variant={statusVariantByResult[result.status]}
              >
                {t(statusKeyByResult[result.status])}
              </Badge>
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button onClick={onDone} type="button">
            {t("channels.sms.done")}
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
          label={t("channels.sms.accountSidLabel")}
          name="accountSid"
          required
        />
        <InputField
          autoComplete="off"
          label={t("channels.sms.authTokenLabel")}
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
            {t("channels.sms.loadNumbers")}
          </Button>
        </div>

        {numbers && numbers.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("channels.sms.noNumbers")}
          </p>
        )}

        {numbers && numbers.length > 0 && (
          <CheckboxGroupField
            label={t("channels.sms.numbersLabel")}
            name="numberSids"
            options={numbers.map((number) => ({
              value: number.sid,
              label:
                number.friendlyName &&
                number.friendlyName !== number.phoneNumber
                  ? `${number.friendlyName} (${number.phoneNumber})`
                  : number.phoneNumber,
              disabled: Boolean(number.connectedInboxId) || !number.smsCapable,
              description: numberDescription(t, number),
              // The in-use warning carries a full webhook URL: it wraps on its
              // own line instead of being cut off in the one-line description.
              below: numberInUseWarning(t, number),
            }))}
          />
        )}

        <div className="flex justify-end">
          <Button
            disabled={
              !numbers || selectedCount === 0 || form.formState.isSubmitting
            }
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
  number: TwilioSmsNumberResource,
): string | undefined {
  if (number.connectedInboxId) {
    return t("channels.sms.alreadyConnected")
  }
  if (!number.smsCapable) {
    return t("channels.sms.notSmsCapable")
  }
  // No "Supports MMS" hint: outbound MMS is not offered yet (docs/sms.md).
  return
}

function numberInUseWarning(
  t: ReturnType<typeof useTranslations>,
  number: TwilioSmsNumberResource,
): ReactNode {
  if (!number.inUseBy || number.connectedInboxId || !number.smsCapable) {
    return
  }
  return (
    <p
      className="flex items-start gap-1.5 text-amber-700 text-xs dark:text-amber-400"
      data-slot="sms-in-use-warning"
    >
      <TriangleAlertIcon
        aria-hidden="true"
        className="mt-px size-3.5 shrink-0"
      />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
        {t("channels.sms.inUseWarning", { url: number.inUseBy })}
      </span>
    </p>
  )
}
