"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useMutation } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { toast } from "sonner"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"
import { ManualTokenGuide } from "./manual-token-guide"
import { OwnAppWebhook } from "./own-app-webhook"
import { TokenField } from "./token-field"
import { TokenPreview } from "./token-preview"

/**
 * A channel's manual connect, laid out like WhatsApp's: the guide and the token
 * field inline, then Verify and on to the account picker. A token of an app
 * the account has not saved yet adds that app, and its webhook values are then
 * shown, as WhatsApp does after a manual connect.
 */
export function ManualTokenConnectForm({
  config,
  workspaceId,
}: {
  config: ManualTokenConnectConfig
  workspaceId: string
}) {
  const t = useBrandedTranslator()
  const tm = useManualTokenMessages(config)
  const router = useRouter()
  const ownApp = config.useOwnApp(workspaceId).app
  const invalidateOwnApp = config.useInvalidateOwnApp()
  const [token, setToken] = useState("")

  const verify = useMutation({
    mutationFn: config.preview,
    // The check may have saved the token's app as the account's own even when
    // it then failed (the saved app is not rolled back): read it back either way.
    onSettled: () => invalidateOwnApp(),
  })
  const start = useMutation({
    mutationFn: config.startSession,
    onSuccess: ({ selectPath }) => router.push(selectPath),
    onError: (error) => toast.error(config.errorMessage(error, t)),
  })

  const preview = verify.data ?? null
  const hasSelectableItem = preview?.items.some((item) => item.selectable)
  const showOwnApp =
    preview?.isOwnApp && ownApp?.appId === preview.appId ? ownApp : null
  const accessToken = token.trim()

  return (
    <div className="space-y-5">
      <ManualTokenGuide config={config} />
      <TokenField
        config={config}
        error={verify.error ? config.errorMessage(verify.error, t) : null}
        isVerifying={verify.isPending}
        onChange={(value) => {
          setToken(value)
          // Typing a new token makes an earlier check stale.
          verify.reset()
        }}
        onVerify={() => verify.mutate({ workspaceId, accessToken })}
        value={token}
      />

      {preview ? <TokenPreview config={config} preview={preview} /> : null}

      {showOwnApp ? (
        <div className="space-y-2 rounded-md border p-3">
          <p className="font-medium text-sm">{tm("ownApp.webhookTitle")}</p>
          <OwnAppWebhook app={showOwnApp} config={config} />
        </div>
      ) : null}

      <div className="flex justify-end">
        <Button
          disabled={!hasSelectableItem || start.isPending}
          onClick={() => start.mutate({ workspaceId, accessToken })}
          size="sm"
          type="button"
          variant="secondary"
        >
          {start.isPending ? <Loader2Icon className="animate-spin" /> : null}
          {tm("connect.selectPages")}
        </Button>
      </div>
    </div>
  )
}
