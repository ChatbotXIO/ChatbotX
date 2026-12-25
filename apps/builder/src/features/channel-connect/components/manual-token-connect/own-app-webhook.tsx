"use client"

import { useManualTokenMessages } from "../../hooks/use-manual-token-messages"
import type {
  ManualTokenConnectConfig,
  ManualTokenOwnApp,
} from "../../lib/manual-token-connect"
import { WebhookSetupValues } from "./webhook-setup-values"

/**
 * The two values to enter in the owner's own app webhook settings and the
 * fields to subscribe: what WhatsApp shows after a manual connect.
 */
export function OwnAppWebhook({
  config,
  app,
}: {
  config: ManualTokenConnectConfig
  app: ManualTokenOwnApp
}) {
  const tm = useManualTokenMessages(config)

  return (
    <WebhookSetupValues
      callbackUrl={app.webhookUrl}
      fields={config.webhookFields}
      hint={tm("ownApp.webhookHint")}
      labels={{
        callbackUrl: tm("ownApp.callbackUrl"),
        verifyToken: tm("ownApp.verifyToken"),
        subscribeFields: tm("ownApp.subscribeFields"),
      }}
      unsignedNotice={tm("ownApp.unsignedWebhookNotice")}
      verifyToken={app.verifyToken}
    />
  )
}

/**
 * The own app's webhook values for one connected account, to copy again later:
 * nothing unless the person is the owner and the account uses that app.
 */
export function OwnAppWebhookForApp({
  config,
  workspaceId,
  appId,
}: {
  config: ManualTokenConnectConfig
  workspaceId: string
  appId: string
}) {
  const tm = useManualTokenMessages(config)
  const { app } = config.useOwnApp(workspaceId)

  if (app?.appId !== appId) {
    return null
  }
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-sm">{tm("ownApp.webhookTitle")}</h3>
      <OwnAppWebhook app={app} config={config} />
    </section>
  )
}
