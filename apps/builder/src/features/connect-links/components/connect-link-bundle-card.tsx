"use client"

import type {
  ChannelType,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { CheckCircle2Icon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId } from "react"
import { useFormStatus } from "react-dom"
import { startConnectLinkBundleAttemptAction } from "@/app/connect-link/bundle-actions"
import { InboxIcon } from "@/features/inboxes/components/inbox-icon"
import type { BundleAccountChip } from "../lib/resolve-bundle-page"
import { useConnectLinkProviderLabel } from "../lib/use-provider-label"

type ConnectLinkBundleCardProps = {
  token: string
  provider: IntegrationType
  channel: ChannelType
  /** One per card, minted when the page renders: a double click is one attempt. */
  attemptToken: string
  accounts: BundleAccountChip[]
  hiddenAccountCount: number
}

function ConnectButton({
  connected,
  labelId,
}: {
  connected: boolean
  /** The channel's name: read after the button's own label ("Connect", then "Instagram"). */
  labelId: string
}) {
  const t = useTranslations("connectLinkBundlePage")
  const { pending } = useFormStatus()
  return (
    <Button
      aria-busy={pending}
      aria-describedby={labelId}
      className="min-w-28 shrink-0"
      disabled={pending}
      type="submit"
      variant={connected ? "outline" : "default"}
    >
      {pending ? <Loader2Icon aria-hidden className="animate-spin" /> : null}
      {pending ? t("connecting") : t(connected ? "addAnother" : "connect")}
    </Button>
  )
}

export function ConnectLinkBundleCard({
  token,
  provider,
  channel,
  attemptToken,
  accounts,
  hiddenAccountCount,
}: ConnectLinkBundleCardProps) {
  const t = useTranslations("connectLinkBundlePage")
  const connected = accounts.length > 0
  const labelId = useId()
  const label = useConnectLinkProviderLabel()(provider)

  return (
    <li className="rounded-xl border bg-card p-4 text-start shadow-xs">
      <form
        action={startConnectLinkBundleAttemptAction}
        className="flex items-center justify-between gap-3"
      >
        <input name="token" type="hidden" value={token} />
        <input name="provider" type="hidden" value={provider} />
        <input name="attemptToken" type="hidden" value={attemptToken} />
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
            <InboxIcon channel={channel} showLabel={false} size="large" />
          </span>
          <div className="min-w-0">
            <p className="break-words font-medium" id={labelId}>
              {label}
            </p>
            {connected ? (
              <p className="mt-0.5 flex items-center gap-1 font-medium text-emerald-700 text-sm dark:text-emerald-400">
                <CheckCircle2Icon aria-hidden className="size-4" />
                {t("connected")}
              </p>
            ) : null}
          </div>
        </div>
        <ConnectButton connected={connected} labelId={labelId} />
      </form>
      {connected ? (
        <ul
          aria-label={t("accountsLabel")}
          className="mt-3 flex flex-wrap gap-2"
        >
          {accounts.map((account) => (
            <li
              className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-emerald-800 text-sm dark:bg-emerald-950 dark:text-emerald-200"
              key={account.id}
            >
              <span
                aria-hidden
                className="size-1.5 rounded-full bg-emerald-500"
              />
              {account.maskedName}
            </li>
          ))}
          {hiddenAccountCount > 0 ? (
            <li className="inline-flex items-center rounded-full bg-muted px-3 py-1 text-muted-foreground text-sm">
              {t("moreAccounts", { count: hiddenAccountCount })}
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  )
}
