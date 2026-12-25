"use client"

import { CopyableField } from "@/components/copyable-field"

type WebhookSetupValuesProps = {
  callbackUrl: string
  verifyToken: string
  /** Webhook fields to subscribe in the Meta app. */
  fields: readonly string[]
  /** Every label and sentence is passed in, so the block names no channel. */
  labels: {
    callbackUrl: string
    verifyToken: string
    subscribeFields: string
  }
  hint?: string
  /** Shown when incoming webhooks are not signature-verified. */
  unsignedNotice?: string
}

/** The two values to enter in a Meta app's webhook settings and the fields to subscribe. */
export function WebhookSetupValues({
  callbackUrl,
  verifyToken,
  fields,
  labels,
  hint,
  unsignedNotice,
}: WebhookSetupValuesProps) {
  return (
    <div className="space-y-3">
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {unsignedNotice && (
        <p className="text-amber-700 text-xs dark:text-amber-400" role="status">
          {unsignedNotice}
        </p>
      )}
      <CopyableField label={labels.callbackUrl} value={callbackUrl} />
      <CopyableField label={labels.verifyToken} secret value={verifyToken} />
      <div className="space-y-1.5">
        <p className="font-medium text-sm">{labels.subscribeFields}</p>
        <ul className="flex flex-wrap gap-1.5">
          {fields.map((field) => (
            <li className="rounded-md border px-2 py-0.5" key={field}>
              <code className="text-xs">{field}</code>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
