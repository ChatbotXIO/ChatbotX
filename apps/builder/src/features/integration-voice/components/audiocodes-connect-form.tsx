"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Loader2Icon, PlusIcon, XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { connectAudioCodesAction } from "../actions/connect-audiocodes.action"
import type {
  AudioCodesEndpointResource,
  AudioCodesNumberConnectResult,
} from "../schema/resource"
import {
  AudioCodesEndpointCard,
  useSetAudioCodesEndpoint,
} from "./audiocodes-endpoint-card"

/** Same pattern as `connectAudioCodesRequest`. */
const E164 = /^\+[1-9]\d{1,14}$/

const statusKeyByResult = {
  connected: "channels.voice.status.connected",
  duplicated: "channels.voice.status.duplicated",
  failed: "channels.voice.status.failed",
} as const satisfies Record<AudioCodesNumberConnectResult["status"], string>

const statusVariantByResult = {
  connected: "default",
  duplicated: "secondary",
  failed: "destructive",
} as const satisfies Record<AudioCodesNumberConnectResult["status"], string>

const reasonKeyByCode = {
  duplicated: "channels.voice.reason.duplicated",
  unknown: "channels.voice.reason.unknown",
} as const satisfies Record<
  NonNullable<AudioCodesNumberConnectResult["reason"]>,
  string
>

/** AudioCodes connect: a list of E.164 numbers → Connect → per-number results and the endpoint card. */
export function AudioCodesConnectForm({
  workspaceId,
  onDone,
}: {
  workspaceId: string
  onDone: () => void
}) {
  const t = useTranslations()
  const invalidateInboxes = useInvalidateInboxes()
  const setEndpoint = useSetAudioCodesEndpoint(workspaceId)
  const [numbers, setNumbers] = useState<string[]>([""])
  const [outcome, setOutcome] = useState<{
    results: AudioCodesNumberConnectResult[]
    endpoint: AudioCodesEndpointResource | null
  } | null>(null)

  const { execute, isPending } = useAction(
    connectAudioCodesAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (!data) {
          return
        }
        invalidateInboxes()
        if (data.endpoint) {
          setEndpoint(data.endpoint)
        }
        setOutcome(data)
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const trimmed = numbers.map((value) => value.trim())
  const isInvalid = (value: string) => value !== "" && !E164.test(value)
  const canSubmit =
    trimmed.length > 0 && trimmed.every((value) => E164.test(value))

  if (outcome) {
    return (
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-2">
          {outcome.results.map((result) => (
            <li
              className="flex items-center justify-between gap-2 text-sm"
              key={result.phoneNumber}
            >
              <span className="min-w-0 truncate">
                {result.phoneNumber}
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
        {outcome.endpoint && (
          <AudioCodesEndpointCard
            token={outcome.endpoint.token}
            workspaceId={workspaceId}
          />
        )}
        <div className="flex justify-end">
          <Button onClick={onDone} type="button">
            {t("channels.voice.done")}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSubmit) {
          execute({ phoneNumbers: [...new Set(trimmed)] })
        }
      }}
    >
      <div className="flex flex-col gap-2">
        <span className="font-medium text-sm">
          {t("channels.voice.phoneNumbersLabel")}
        </span>
        {numbers.map((value, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and have no stable id.
          <div className="flex flex-col gap-1" key={index}>
            <div className="flex gap-2">
              <Input
                aria-invalid={isInvalid(value.trim())}
                aria-label={t("channels.voice.phoneNumber")}
                autoComplete="off"
                onChange={(event) =>
                  setNumbers((prev) =>
                    prev.map((item, i) =>
                      i === index ? event.target.value : item,
                    ),
                  )
                }
                placeholder="+15551234567"
                value={value}
              />
              <Button
                aria-label={t("channels.voice.removeNumber")}
                disabled={numbers.length === 1}
                onClick={() =>
                  setNumbers((prev) => prev.filter((_, i) => i !== index))
                }
                size="icon"
                type="button"
                variant="ghost"
              >
                <XIcon aria-hidden className="size-4" />
              </Button>
            </div>
            {isInvalid(value.trim()) && (
              <span className="text-destructive text-xs">
                {t("channels.voice.invalidPhoneNumber")}
              </span>
            )}
          </div>
        ))}
        <div>
          <Button
            onClick={() => setNumbers((prev) => [...prev, ""])}
            size="sm"
            type="button"
            variant="secondary"
          >
            <PlusIcon aria-hidden className="size-4" />
            {t("channels.voice.addNumber")}
          </Button>
        </div>
      </div>
      <div className="flex justify-end">
        <Button disabled={!canSubmit || isPending} type="submit">
          {isPending && <Loader2Icon className="animate-spin" />}
          {t("actions.connect")}
        </Button>
      </div>
    </form>
  )
}
