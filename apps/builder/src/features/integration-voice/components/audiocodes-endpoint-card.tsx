"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { orpc } from "@/lib/orpc/query"
import { regenerateAudioCodesTokenAction } from "../actions/regenerate-audiocodes-token.action"
import type { AudioCodesEndpointResource } from "../schema/resource"

/** Seeds the endpoint query so the card renders without a round trip (prefix only; the token is kept in component state). */
export const useSetAudioCodesEndpoint = (workspaceId: string) => {
  const queryClient = useQueryClient()
  return (endpoint: AudioCodesEndpointResource) =>
    queryClient.setQueryData(
      orpc.voice.getAudioCodesEndpoint.queryKey({ input: { workspaceId } }),
      { data: { ...endpoint, token: null } },
    )
}

function CopyRow({
  label,
  value,
  type,
}: {
  label: string
  value: string
  type?: "password"
}) {
  const t = useTranslations()
  const [, copy] = useCopyToClipboard()
  return (
    <div className="flex flex-col gap-1">
      <span className="font-medium text-sm">{label}</span>
      <div className="flex gap-2">
        <Input aria-label={label} readOnly type={type} value={value} />
        <Button
          onClick={() =>
            copy(value).then(() =>
              toast.success(t("messages.copiedToClipboard")),
            )
          }
          type="button"
          variant="secondary"
        >
          <CopyIcon aria-hidden className="size-4" />
          {t("actions.copy")}
        </Button>
      </div>
    </div>
  )
}

/**
 * The workspace's AudioCodes LiveHub connection: Bot URL, token prefix and the
 * setup steps. The token is shown only when `token` is passed (right after a
 * connect) or after Regenerate; it can never be read back.
 */
export function AudioCodesEndpointCard({
  workspaceId,
  token: initialToken = null,
}: {
  workspaceId: string
  token?: string | null
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [freshToken, setFreshToken] = useState<string | null>(initialToken)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const query = useQuery(
    orpc.voice.getAudioCodesEndpoint.queryOptions({ input: { workspaceId } }),
  )

  const { execute: regenerate, isPending } = useAction(
    regenerateAudioCodesTokenAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (!data) {
          return
        }
        setFreshToken(data.token)
        setConfirmOpen(false)
        queryClient.invalidateQueries({
          queryKey: orpc.voice.getAudioCodesEndpoint.key(),
        })
        toast.success(t("channels.voice.tokenRegenerated"))
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const endpoint = query.data?.data
  if (!endpoint) {
    return null
  }
  const steps = [
    "channels.voice.liveHubStep1",
    "channels.voice.liveHubStep2",
    "channels.voice.liveHubStep3",
    "channels.voice.liveHubStep4",
  ] as const

  return (
    <div className="flex flex-col gap-4 rounded-md border p-4">
      <h3 className="font-semibold text-sm">
        {t("channels.voice.endpointTitle")}
      </h3>
      <CopyRow
        label={t("channels.voice.botUrlLabel")}
        value={endpoint.botUrl}
      />
      {freshToken ? (
        <>
          <CopyRow
            label={t("channels.voice.tokenLabel")}
            type="password"
            value={freshToken}
          />
          <Alert>
            <AlertDescription>
              {t("channels.voice.tokenShownOnce")}
            </AlertDescription>
          </Alert>
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          {t("channels.voice.tokenPrefixInfo", {
            prefix: endpoint.tokenPrefix,
          })}
        </p>
      )}
      <div>
        <Button
          onClick={() => setConfirmOpen(true)}
          type="button"
          variant="secondary"
        >
          {t("actions.regenerate")}
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        <span className="font-medium text-sm">
          {t("channels.voice.stepsTitle")}
        </span>
        <ol className="list-decimal ps-5 text-muted-foreground text-sm">
          {steps.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ol>
      </div>

      <Dialog onOpenChange={setConfirmOpen} open={confirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("channels.voice.regenerateTitle")}</DialogTitle>
            <DialogDescription>
              {t("channels.voice.regenerateWarning")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setConfirmOpen(false)}
              type="button"
              variant="outline"
            >
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={isPending}
              onClick={() => regenerate()}
              type="button"
              variant="destructive"
            >
              {isPending && <Loader2Icon className="animate-spin" />}
              {t("actions.regenerate")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
